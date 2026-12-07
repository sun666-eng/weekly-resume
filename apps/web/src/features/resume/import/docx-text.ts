import { t } from "@lingui/core/macro";
import { Unzip, UnzipInflate, unzipSync } from "fflate";
import { ResumeImportError } from "./errors";

const MAX_FILE_BYTES = 15 * 1024 * 1024;
const MAX_XML_BYTES = 2 * 1024 * 1024;
const WORD_NAMESPACES = new Set([
	"http://schemas.openxmlformats.org/wordprocessingml/2006/main",
	"http://purl.oclc.org/ooxml/wordprocessingml/main",
]);

const invalidFile = () =>
	new ResumeImportError(t`This file is not a readable DOCX document. Save an unencrypted .docx copy and try again.`);
const isWord = (element: Element, name: string) =>
	element.localName === name && WORD_NAMESPACES.has(element.namespaceURI ?? "");

function parseXml(xml: string): Document {
	if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalidFile();
	const document = new DOMParser().parseFromString(xml, "application/xml");
	if (document.getElementsByTagName("parsererror").length > 0) throw invalidFile();
	return document;
}

/** Extract text, never HTML. No links, macros or external relationships are executed. */
export function extractWordXmlText(xml: string): string {
	return readWordDocument(parseXml(xml));
}

function readWordDocument(document: Document): string {
	const root = document.documentElement;
	if (!["document", "hdr", "ftr"].some((name) => isWord(root, name))) throw invalidFile();
	const body = isWord(root, "document") ? Array.from(root.children).find((child) => isWord(child, "body")) : root;
	if (!body) throw invalidFile();
	const read = (node: Node): string => {
		if (node.nodeType !== Node.ELEMENT_NODE) return "";
		const element = node as Element;
		// Match visible final text: revisions marked deleted and instruction/hidden runs are excluded.
		if (isWord(element, "del") || isWord(element, "moveFrom") || isWord(element, "instrText")) return "";
		if (isWord(element, "r")) {
			const properties = Array.from(element.children).find((child) => isWord(child, "rPr"));
			if (
				properties &&
				Array.from(properties.children).some(
					(child) =>
						isWord(child, "vanish") &&
						!Array.from(child.attributes).some(
							(attribute) => attribute.name.split(":").at(-1) === "val" && /^(0|false|off)$/.test(attribute.value),
						),
				)
			)
				return "";
		}
		if (isWord(element, "t")) return element.textContent ?? "";
		if (isWord(element, "tab")) return "  ";
		if (isWord(element, "br") || isWord(element, "cr")) return "\n";
		const text = Array.from(element.childNodes).map(read).join("");
		if (isWord(element, "p")) return `${text}\n`;
		// A row stays a row; two spaces preserve company/role/date cell boundaries for the parser.
		if (isWord(element, "tc")) return `${text.trim().replace(/\n+/g, "  ")}  `;
		if (isWord(element, "tr")) return `${text.trim()}\n`;
		return text;
	};
	return read(body)
		.replace(/\r/g, "")
		.replace(/[ \t]+\n/g, "\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

function decodeXml(bytes: Uint8Array): string {
	const utf16le = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0);
	const utf16be = (bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c);
	return new TextDecoder(utf16le ? "utf-16le" : utf16be ? "utf-16be" : "utf-8", { fatal: true }).decode(bytes);
}

function referencedPageText(
	files: Record<string, Uint8Array>,
	elements: Element[],
	rels: Element[],
	kind: "header" | "footer",
): string[] {
	const references = elements.filter((element) => isWord(element, `${kind}Reference`));
	const parts = new Set<string>();
	const text = new Set<string>();
	for (const reference of references) {
		const id = Array.from(reference.attributes).find((attribute) => attribute.name.split(":").at(-1) === "id")?.value;
		const rel = rels.find((element) => element.getAttribute("Id") === id);
		if (!rel || rel.getAttribute("TargetMode") === "External") continue;
		const target = (rel.getAttribute("Target") ?? "").replace(/^(?:\.\/)+/, "");
		const key = target.startsWith("/word/") ? target.slice(1) : `word/${target}`;
		if (!/^word\/(?:header|footer)[0-9]+\.xml$/.test(key) || !key.startsWith(`word/${kind}`)) continue;
		if (files[key] && !parts.has(key)) {
			parts.add(key);
			const content = extractWordXmlText(decodeXml(files[key]));
			// A standalone document title in the running header can otherwise become the person's name.
			const lines =
				kind === "header"
					? content
							.split("\n")
							.filter((line) => !/^(?:简历|个人简历|求职简历|résumé|resume|curriculum vitae|cv)$/i.test(line.trim()))
					: [content];
			text.add(lines.join("\n").trim());
		}
	}
	return [...text].filter(Boolean);
}

function readDocxBytes(file: File, signal?: AbortSignal) {
	if (!signal) return file.arrayBuffer();
	const reader = new FileReader();
	const abort = () => reader.abort();
	signal.addEventListener("abort", abort, { once: true });
	return new Promise<ArrayBuffer>((resolve, reject) => {
		reader.onload = () => resolve(reader.result as ArrayBuffer);
		reader.onerror = () => reject(reader.error);
		reader.onabort = () => reject(signal.reason);
		reader.readAsArrayBuffer(file);
	}).finally(() => signal.removeEventListener("abort", abort));
}

async function readWordParts(bytes: Uint8Array, signal?: AbortSignal) {
	const sizes = new Map<string, number>();
	let entries = 0;
	let total = 0;
	// Check the central directory before allocating. Returning false skips inflation for every entry.
	unzipSync(bytes, {
		filter(entry) {
			if (++entries > 1024) throw invalidFile();
			if (/^word\/(document\.xml|_rels\/document\.xml\.rels|(?:header|footer)[0-9]+\.xml)$/.test(entry.name)) {
				total += entry.originalSize;
				if (sizes.has(entry.name) || total > MAX_XML_BYTES || entry.size > MAX_FILE_BYTES) throw invalidFile();
				sizes.set(entry.name, entry.originalSize);
			}
			return false;
		},
	});
	const files: Record<string, Uint8Array> = {};
	const stream = new Unzip((entry) => {
		const size = sizes.get(entry.name);
		if (size === undefined) return;
		if (files[entry.name]) throw invalidFile();
		const part = new Uint8Array(size);
		let offset = 0;
		entry.ondata = (error, chunk, final) => {
			if (error || offset + chunk.length > size) throw invalidFile();
			part.set(chunk, offset);
			offset += chunk.length;
			if (final) {
				if (offset !== size) throw invalidFile();
				files[entry.name] = part;
			}
		};
		entry.start();
	});
	stream.register(UnzipInflate);
	let lastYield = performance.now();
	for (let start = 0; start < bytes.length; start += 8192) {
		if (signal && performance.now() - lastYield >= 8) {
			await new Promise<void>((resolve) => setTimeout(resolve, 0));
			lastYield = performance.now();
		}
		signal?.throwIfAborted();
		const end = Math.min(start + 8192, bytes.length);
		stream.push(bytes.subarray(start, end), end === bytes.length);
	}
	if (Object.keys(files).length !== sizes.size) throw invalidFile();
	return files;
}

/** Browser-only DOCX text extraction. Inflate only selected text XML, with bounded input/output sizes. */
export async function extractDocxText(file: File, signal?: AbortSignal): Promise<string> {
	signal?.throwIfAborted();
	if (file.size > MAX_FILE_BYTES)
		throw new ResumeImportError(t`This Word file is too large. Please use a file smaller than 15 MB.`);
	try {
		const bytes = new Uint8Array(await readDocxBytes(file, signal));
		signal?.throwIfAborted();
		if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) throw invalidFile();
		const files = await readWordParts(bytes, signal);
		signal?.throwIfAborted();
		const xmlBytes = files["word/document.xml"];
		if (!xmlBytes) throw invalidFile();
		const document = parseXml(decodeXml(xmlBytes));
		const relBytes = files["word/_rels/document.xml.rels"];
		const rels = relBytes
			? Array.from(parseXml(decodeXml(relBytes)).getElementsByTagName("*")).filter(
					(element) => element.localName === "Relationship",
				)
			: [];
		const elements = rels.length ? Array.from(document.getElementsByTagName("*")) : [];
		const text = [
			...referencedPageText(files, elements, rels, "header"),
			readWordDocument(document),
			...referencedPageText(files, elements, rels, "footer"),
		]
			.filter(Boolean)
			.join("\n");
		if (!text)
			throw new ResumeImportError(
				t`This Word document has no readable text. Images and scanned pages cannot be imported with basic recognition.`,
			);
		return text;
	} catch (error) {
		signal?.throwIfAborted();
		// Preserve our localized errors; never leak raw ZIP/parser implementation messages.
		if (error instanceof ResumeImportError) throw error;
		throw invalidFile();
	}
}
