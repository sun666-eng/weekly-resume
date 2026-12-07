import type { UIMessage } from "ai";
import type { buildDeepSeekWebTools } from "./deepseek-web-tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ORPCError } from "@orpc/client";

const dbMock = {
	select: vi.fn(),
	insert: vi.fn(),
	update: vi.fn(),
	delete: vi.fn(),
	transaction: vi.fn(async <T>(callback: (tx: typeof dbMock) => Promise<T>) => callback(dbMock)),
};

const clearActiveAgentRunIfCurrentMock = vi.fn();
const claimActiveAgentRunMock = vi.fn();
const messagesPersistenceMock = {
	applyStepToUiMessage: vi.fn((message: unknown) => message),
	insertDraftAssistantMessage: vi.fn(),
	upsertAssistantUiMessage: vi.fn(),
	deleteDraftIfEmpty: vi.fn(),
	nextMessageSequence: vi.fn(async () => 1),
	touchThread: vi.fn(),
	withAccumulatedUsageMetadata: vi.fn((_previous: unknown, next: unknown) => next),
};
const storageServiceMock = {
	delete: vi.fn(),
	write: vi.fn(),
	read: vi.fn(),
};

const resumeServiceMock = {
	create: vi.fn(),
	getById: vi.fn(),
	patch: vi.fn(),
	patchInTransaction: vi.fn(),
	notifyResumePatched: vi.fn(),
};
const planAgentRollbackMock = vi.fn();

const aiProvidersServiceMock = {
	getRunnableById: vi.fn(),
	getDefaultRunnable: vi.fn(),
	markUsed: vi.fn(),
};

vi.mock("@reactive-resume/db/client", () => ({ db: dbMock }));
vi.mock("@reactive-resume/db/schema", () => ({
	agentThread: {
		id: "agent_threads.id",
		userId: "agent_threads.user_id",
		deletedAt: "agent_threads.deleted_at",
		archivedAt: "agent_threads.archived_at",
		status: "agent_threads.status",
		reviewPatches: "agent_threads.review_patches",
		activeRunId: "agent_threads.active_run_id",
		activeStreamId: "agent_threads.active_stream_id",
		activeRunStartedAt: "agent_threads.active_run_started_at",
		aiProviderId: "agent_threads.ai_provider_id",
		workingResumeId: "agent_threads.working_resume_id",
		sourceResumeId: "agent_threads.source_resume_id",
		title: "agent_threads.title",
		lastMessageAt: "agent_threads.last_message_at",
		createdAt: "agent_threads.created_at",
		updatedAt: "agent_threads.updated_at",
	},
	agentMessage: {
		id: "agent_messages.id",
		threadId: "agent_messages.thread_id",
		userId: "agent_messages.user_id",
		role: "agent_messages.role",
		status: "agent_messages.status",
		sequence: "agent_messages.sequence",
		uiMessage: "agent_messages.ui_message",
	},
	agentAction: {
		id: "agent_actions.id",
		threadId: "agent_actions.thread_id",
		userId: "agent_actions.user_id",
		resumeId: "agent_actions.resume_id",
		kind: "agent_actions.kind",
		status: "agent_actions.status",
		appliedUpdatedAt: "agent_actions.applied_updated_at",
		createdAt: "agent_actions.created_at",
	},
	agentAttachment: {
		id: "agent_attachments.id",
		threadId: "agent_attachments.thread_id",
		userId: "agent_attachments.user_id",
		messageId: "agent_attachments.message_id",
		storageKey: "agent_attachments.storage_key",
		filename: "agent_attachments.filename",
		mediaType: "agent_attachments.media_type",
		size: "agent_attachments.size",
		createdAt: "agent_attachments.created_at",
	},
	resume: {
		name: "resume.name",
		id: "resume.id",
		userId: "resume.user_id",
		slug: "resume.slug",
		data: "resume.data",
		updatedAt: "resume.updated_at",
		isLocked: "resume.is_locked",
	},
	aiProvider: {
		label: "ai_provider.label",
		id: "ai_provider.id",
		userId: "ai_provider.user_id",
		enabled: "ai_provider.enabled",
		testStatus: "ai_provider.test_status",
	},
}));

vi.mock("drizzle-orm", () => ({
	and: (...conditions: unknown[]) => ({ type: "and", conditions }),
	asc: (value: unknown) => ({ type: "asc", value }),
	count: () => ({ type: "count" }),
	desc: (value: unknown) => ({ type: "desc", value }),
	eq: (left: unknown, right: unknown) => ({ type: "eq", left, right }),
	gte: (left: unknown, right: unknown) => ({ type: "gte", left, right }),
	inArray: (left: unknown, values: unknown[]) => ({ type: "inArray", left, values }),
	isNull: (value: unknown) => ({ type: "isNull", value }),
	or: (...conditions: unknown[]) => ({ type: "or", conditions }),
	max: (value: unknown) => ({ type: "max", value }),
	sql: () => ({ type: "sql" }),
}));

// Spread-actual: pure helpers (isStepCount, safeValidateUIMessages, pruneMessages, ...) stay real;
// only the scripted seams are mocked.
vi.mock("ai", async (importOriginal) => ({
	...(await importOriginal<typeof import("ai")>()),
	convertToModelMessages: vi.fn(),
	ToolLoopAgent: vi.fn(),
}));

// Minimal V4 model stub: the real wrapLanguageModel/addToolInputExamplesMiddleware run against it.
vi.mock("../ai/service", () => ({
	getAgentModel: vi.fn(() => ({
		specificationVersion: "v4",
		provider: "mock",
		modelId: "mock-model",
		supportedUrls: {},
		doGenerate: vi.fn(),
		doStream: vi.fn(),
	})),
}));
vi.mock("../ai/credentials", () => ({
	assertAgentEnvironment: vi.fn(),
	getAgentToolApprovalSecret: vi.fn(() => "test-approval-secret"),
}));
const reserveQuotaMock = vi.hoisted(() => vi.fn());
vi.mock("../ai/quota", () => ({ reserveSystemQuota: reserveQuotaMock }));
vi.mock("@reactive-resume/env/server", () => ({
	env: { SYSTEM_AI_PROVIDER: "openai", SYSTEM_AI_MODEL: "synthetic", SYSTEM_AI_API_KEY: "synthetic-test" },
}));
vi.mock("../ai-providers/service", () => ({ aiProvidersService: aiProvidersServiceMock }));
vi.mock("../resume/service", () => ({ resumeService: resumeServiceMock }));
vi.mock("../resume/resume-data-validation", () => ({ parseStoredResumeData: (data: unknown) => data }));
vi.mock("@reactive-resume/resume/agent-rollback", () => ({ planAgentRollback: planAgentRollbackMock }));
vi.mock("../storage/service", () => ({
	getStorageService: vi.fn(() => storageServiceMock),
	inferContentType: vi.fn(),
}));
vi.mock("./resume", () => ({
	buildAgentDraftResumeName: vi.fn(),
	buildUniqueAgentDraftSlug: vi.fn(),
	normalizeAgentResumePatchOperations: vi.fn((_data, operations) => operations),
}));
vi.mock("./runs", () => ({
	claimActiveAgentRun: claimActiveAgentRunMock,
	clearActiveAgentRunIfCurrent: clearActiveAgentRunIfCurrentMock,
	isStaleAgentRun: vi.fn(() => false),
	reapStaleAgentRun: vi.fn(),
}));
vi.mock("./messages-persistence", () => messagesPersistenceMock);
vi.mock("./streams", () => ({
	agentStreamLifecycle: { create: vi.fn(), resume: vi.fn() },
}));
vi.mock("./tools", () => ({
	buildAgentInstructions: vi.fn(),
	buildAgentTools: vi.fn(() => ({})),
}));
vi.mock("@reactive-resume/schema/resume/default", () => ({ defaultResumeData: {} }));
vi.mock("@reactive-resume/utils/string", () => ({ generateId: () => "test-id" }));
vi.mock("@orpc/server", () => ({ streamToEventIterator: vi.fn() }));

beforeEach(() => {
	for (const mock of Object.values(dbMock)) mock.mockReset();
	dbMock.transaction.mockImplementation(async <T>(callback: (tx: typeof dbMock) => Promise<T>) => callback(dbMock));
	clearActiveAgentRunIfCurrentMock.mockReset();
	claimActiveAgentRunMock.mockReset();
	reserveQuotaMock.mockReset();
	for (const mock of Object.values(messagesPersistenceMock)) mock.mockReset();
	messagesPersistenceMock.applyStepToUiMessage.mockImplementation((message: unknown) => message);
	messagesPersistenceMock.insertDraftAssistantMessage.mockResolvedValue({ rowId: "draft-row-1", sequence: 1 });
	messagesPersistenceMock.upsertAssistantUiMessage.mockResolvedValue({ rowId: "draft-row-1" });
	messagesPersistenceMock.deleteDraftIfEmpty.mockResolvedValue(undefined);
	messagesPersistenceMock.withAccumulatedUsageMetadata.mockImplementation((_previous: unknown, next: unknown) => next);
	messagesPersistenceMock.nextMessageSequence.mockResolvedValue(1);
	for (const mock of Object.values(storageServiceMock)) mock.mockReset();
	for (const mock of Object.values(resumeServiceMock)) mock.mockReset();
	planAgentRollbackMock.mockReset();
	planAgentRollbackMock.mockImplementation((actions: { snapshotData: unknown }[]) => ({
		data: actions[0]?.snapshotData,
		conflicts: [],
	}));
	for (const mock of Object.values(aiProvidersServiceMock)) mock.mockReset();
});

function buildArchivedThread(overrides: Record<string, unknown> = {}) {
	return {
		id: "thread-1",
		userId: "user-1",
		aiProviderId: "provider-1",
		workingResumeId: "resume-1",
		sourceResumeId: null,
		title: "Archived thread",
		status: "archived",
		reviewPatches: false,
		activeRunId: null,
		activeStreamId: null,
		activeRunStartedAt: null,
		lastMessageAt: new Date("2026-05-01T00:00:00.000Z"),
		archivedAt: new Date("2026-05-02T00:00:00.000Z"),
		deletedAt: null,
		createdAt: new Date("2026-04-01T00:00:00.000Z"),
		updatedAt: new Date("2026-05-02T00:00:00.000Z"),
		...overrides,
	};
}

function buildActiveThread(overrides: Record<string, unknown> = {}) {
	return buildArchivedThread({
		status: "active",
		title: "Active thread",
		activeRunId: null,
		activeStreamId: null,
		archivedAt: null,
		...overrides,
	});
}

describe("system provider threads", () => {
	it.each(["startup", "preamble", "sdk-error", "text", "step"] as const)(
		"refunds only an empty failed run (%s)",
		async (stage) => {
			const [{ agentService }, { convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, toolModule] =
				await Promise.all([import("./service"), import("ai"), import("./streams"), import("./tools")]);
			const realTools = await vi.importActual<typeof import("./tools")>("./tools");
			vi.mocked(toolModule.buildAgentTools).mockImplementationOnce(realTools.buildAgentTools);
			const primary = { provider: "openai", model: "gpt-5", apiKey: "synthetic-primary", baseURL: "" };
			const endpoints =
				stage === "step"
					? [primary]
					: [
							primary,
							{ provider: "deepseek", model: "relay", baseURL: "https://relay.example/v1", apiKey: "synthetic-last" },
						];
			const systemConfig = {
				...primary,
				endpoints,
				cooldownMs: 180000,
				defaultRelayTimeoutMs: 12000,
				label: "Free",
				dailyLimit: 1,
			};
			aiProvidersServiceMock.getRunnableById.mockResolvedValue({ id: "__system_default__", ...primary, systemConfig });
			const thread = buildActiveThread({ aiProviderId: null });
			const message = {
				id: "new-user-message",
				role: "user" as const,
				parts: [{ type: "text" as const, text: "Synthetic" }],
			};
			const row = { ...thread, role: "user", sequence: 0, uiMessage: message };
			dbMock.select
				.mockReturnValueOnce(selectLimitResult([thread]))
				.mockReturnValueOnce(selectWhereResult([{ total: 2 }]))
				.mockReturnValueOnce(selectOrderByResult([row]));
			dbMock.insert.mockReturnValue({ values: () => ({ returning: async () => [row] }) });
			claimActiveAgentRunMock.mockResolvedValue(true);
			const refund = vi.fn(async () => undefined);
			reserveQuotaMock.mockResolvedValue({ refund });
			vi.mocked(convertToModelMessages).mockResolvedValue([{ role: "user", content: "Synthetic" }]);
			type Hooks = {
				messageMetadata: (input: { part: { type: string; text?: string } }) => unknown;
				onError: (error: unknown) => string;
				onFinish: (event: { responseMessage: typeof message; isAborted: boolean }) => Promise<void>;
			};
			let hooks!: Hooks;
			class Agent {
				async stream({ onStepEnd }: { onStepEnd: (step: unknown) => Promise<void> }) {
					if (stage === "startup") throw new Error("startup failed");
					if (stage === "step") await onStepEnd({ stepNumber: 0, toolCalls: [], finishReason: "stop" });
					return {
						toUIMessageStream(options: Hooks) {
							hooks = options;
							return new ReadableStream();
						},
					};
				}
			}
			vi.mocked(ToolLoopAgent).mockImplementationOnce(Agent as never);
			vi.mocked(agentStreamLifecycle.create).mockImplementationOnce((_id, factory) => {
				factory();
				return Promise.resolve(new ReadableStream());
			});
			const sent = agentService.messages.send({ userId: "user-1", threadId: thread.id, message });
			if (stage === "startup") {
				await expect(sent).rejects.toThrow();
			} else {
				await sent;
				hooks.messageMetadata({ part: { type: "start-step" } });
				if (stage === "text") hooks.messageMetadata({ part: { type: "text-delta", text: "Delivered" } });
				const settings = vi.mocked(ToolLoopAgent).mock.lastCall?.[0];
				if (stage === "sdk-error" || stage === "text") {
					if (!settings || !("onError" in settings) || typeof settings.onError !== "function")
						throw new Error("Missing SDK error callback");
					await settings.onError();
				}
				if (stage === "sdk-error") expect(refund).toHaveBeenCalledOnce();
				expect(hooks.onError(new Error(primary.apiKey))).toBe("Agent run failed.");
				hooks.onError(new Error("duplicate callback"));
				await hooks.onFinish({ responseMessage: message, isAborted: false });
			}
			expect(reserveQuotaMock).toHaveBeenCalledTimes(1);
			expect(refund).toHaveBeenCalledTimes(stage === "text" || stage === "step" ? 0 : 1);
			const tools = vi.mocked(ToolLoopAgent).mock.lastCall?.[0].tools ?? {};
			expect("web_search" in tools).toBe(endpoints.length === 1);
			expect("read_resume" in tools).toBe(true);
		},
	);
	it.each(["new", "builder"] as const)("stores a null FK for the %s entry point", async (entry) => {
		const { agentService } = await import("./service");
		const thread = buildActiveThread({ aiProviderId: null });
		const returning = vi.fn(async () => [thread]);
		const values = vi.fn(() => ({ returning, onConflictDoNothing: () => ({ returning }) }));
		dbMock.insert.mockReturnValue({ values });
		const provider = { id: "__system_default__", label: "Built-in AI" };
		if (entry === "new") {
			aiProvidersServiceMock.getDefaultRunnable.mockResolvedValue(provider);
			resumeServiceMock.create.mockResolvedValue("resume-1");
			dbMock.select.mockReturnValue(selectWhereResult([]));
			await agentService.threads.create({ userId: "user-1", locale: "en-US" });
			expect(aiProvidersServiceMock.getDefaultRunnable).toHaveBeenCalledWith({ userId: "user-1" });
		} else {
			const query = {
				from: () => query,
				leftJoin: () => query,
				where: () => query,
				orderBy: () => query,
				limit: async () => [],
			};
			dbMock.select.mockReturnValue(query);
			aiProvidersServiceMock.getRunnableById.mockResolvedValue(provider);
			resumeServiceMock.getById.mockResolvedValue({ name: "Synthetic" });
			await agentService.threads.getOrCreateForResume({
				userId: "user-1",
				resumeId: "resume-1",
				aiProviderId: provider.id,
			});
			expect(aiProvidersServiceMock.getRunnableById).toHaveBeenCalledWith({ id: provider.id, userId: "user-1" });
		}
		expect(values).toHaveBeenCalledWith(expect.objectContaining({ aiProviderId: null, workingResumeId: "resume-1" }));
		expect(reserveQuotaMock).not.toHaveBeenCalled();
	});
	it.each([true, false])(
		"resolves the stored null provider and accounts only after claiming the run (claimed=%s)",
		async (claimed) => {
			const { agentService } = await import("./service");
			dbMock.select.mockReturnValue(selectLimitResult([buildActiveThread({ aiProviderId: null })]));
			aiProvidersServiceMock.getRunnableById.mockResolvedValue({ id: "__system_default__" });
			claimActiveAgentRunMock.mockResolvedValue(claimed);
			clearActiveAgentRunIfCurrentMock.mockResolvedValue(undefined);
			reserveQuotaMock.mockRejectedValue(new ORPCError("AI_FREE_QUOTA_EXCEEDED", { status: 429 }));
			await expect(
				agentService.messages.send({
					userId: "user-1",
					trustedClient: "192.0.2.18",
					threadId: "thread-1",
					message: { id: "synthetic", role: "user", parts: [{ type: "text", text: "Test" }] },
				}),
			).rejects.toMatchObject(
				claimed ? { code: "AI_FREE_QUOTA_EXCEEDED", status: 429 } : { code: "AGENT_THREAD_BUSY", status: 409 },
			);
			expect(aiProvidersServiceMock.getRunnableById).toHaveBeenCalledWith({
				id: "__system_default__",
				userId: "user-1",
			});
			expect(aiProvidersServiceMock.getDefaultRunnable).not.toHaveBeenCalled();
			if (claimed) {
				expect(reserveQuotaMock).toHaveBeenCalledWith("__system_default__", "user-1", "192.0.2.18");
				expect(clearActiveAgentRunIfCurrentMock).toHaveBeenCalledOnce();
			} else expect(reserveQuotaMock).not.toHaveBeenCalled();
			expect(dbMock.insert).not.toHaveBeenCalled();
		},
	);
});

describe("Agent web research configuration", () => {
	const official = {
		provider: "deepseek",
		model: "deepseek-flash",
		apiKey: "synthetic-official",
		baseURL: "https://api.deepseek.com/v1/",
	};
	const relay = {
		provider: "openai-compatible",
		model: "relay",
		baseURL: "https://relay.example/v1",
		apiKey: "synthetic-relay",
	};
	const laterOfficial = { ...official, model: "later-official", apiKey: "synthetic-later" };
	const sensitiveOfficial = { ...official, model: `model-${relay.apiKey}`, baseURL: undefined };
	const native = { provider: "openai", model: "gpt-5", apiKey: "synthetic-openai", baseURL: "" };
	it.each([
		{ name: "personal", endpoints: undefined, primary: official, research: true, nativeSearch: false },
		{ name: "official system node", endpoints: [official], primary: official, research: true, nativeSearch: false },
		{
			name: "official-only system chain",
			endpoints: [official, laterOfficial],
			primary: official,
			research: true,
			nativeSearch: false,
		},
		{
			name: "official nodes ahead of the configured relay",
			endpoints: [relay, official, laterOfficial],
			prioritized: [official, laterOfficial, relay],
			primary: relay,
			research: true,
			nativeSearch: false,
		},
		{
			name: "official model containing another endpoint's credential",
			endpoints: [relay, sensitiveOfficial, native],
			prioritized: [sensitiveOfficial, relay, native],
			displayedModel: "[redacted]",
			primary: relay,
			research: true,
			nativeSearch: false,
		},
		{
			name: "multi-node OpenAI without official DeepSeek",
			endpoints: [native, relay],
			primary: native,
			research: false,
			nativeSearch: false,
		},
		{ name: "personal native OpenAI", endpoints: undefined, primary: native, research: false, nativeSearch: true },
	])("configures the model, tools and first read for $name", async (fixture) => {
		const { endpoints, prioritized, displayedModel, primary, research, nativeSearch } = fixture;
		const [
			{ agentService },
			{ convertToModelMessages, ToolLoopAgent },
			toolModule,
			{ getAgentModel },
			{ agentStreamLifecycle },
		] = await Promise.all([
			import("./service"),
			import("ai"),
			import("./tools"),
			import("../ai/service"),
			import("./streams"),
		]);
		const realTools = await vi.importActual<typeof toolModule>("./tools");
		vi.mocked(toolModule.buildAgentTools).mockImplementationOnce(realTools.buildAgentTools);
		vi.mocked(toolModule.buildAgentInstructions).mockImplementationOnce(realTools.buildAgentInstructions);
		const thread = buildActiveThread({ aiProviderId: endpoints ? null : "personal" });
		const message = {
			id: "research",
			role: "user" as const,
			parts: [{ type: "text" as const, text: "Research this role" }],
		};
		const row = { id: "row", role: message.role, sequence: 0, uiMessage: message };
		dbMock.select
			.mockReturnValueOnce(selectLimitResult([thread]))
			.mockReturnValueOnce(selectWhereResult([{ total: 2 }]))
			.mockReturnValueOnce(selectOrderByResult([row]));
		dbMock.insert.mockReturnValue({ values: () => ({ returning: async () => [row] }) });
		claimActiveAgentRunMock.mockResolvedValue(true);
		const systemConfig =
			endpoints &&
			Object.freeze({
				...primary,
				endpoints: Object.freeze(endpoints),
				label: "Free",
				dailyLimit: 15,
				cooldownMs: 180000,
				defaultRelayTimeoutMs: 12000,
			});
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: endpoints ? "__system_default__" : "personal",
			...primary,
			systemConfig,
		});
		vi.mocked(convertToModelMessages).mockResolvedValue([{ role: "user", content: "Research this role" }]);
		const usage = { totalTokens: 7 };
		type StreamHooks = {
			messageMetadata(input: { part: { type: "finish"; totalUsage: typeof usage } }): unknown;
			onFinish(input: { responseMessage: UIMessage; isAborted: boolean }): Promise<void>;
		};
		const toUIMessageStream = vi.fn((_hooks: StreamHooks) => new ReadableStream());
		vi.mocked(ToolLoopAgent).mockImplementationOnce(
			class {
				stream() {
					return Promise.resolve({ toUIMessageStream });
				}
			} as never,
		);
		vi.mocked(agentStreamLifecycle.create).mockImplementationOnce((_id, makeStream) => {
			makeStream();
			return Promise.resolve(new ReadableStream());
		});
		await agentService.messages.send({ userId: thread.userId, threadId: thread.id, message });
		const hooks = toUIMessageStream.mock.lastCall?.[0];
		if (!hooks) throw new Error("Missing UI message stream callbacks");
		const metadata = hooks.messageMetadata({ part: { type: "finish", totalUsage: usage } });
		await hooks.onFinish({
			responseMessage: { id: "reply", role: "assistant", parts: [], metadata },
			isAborted: false,
		});

		const first = prioritized?.[0] ?? primary;
		const expectedProvider = { ...first, baseURL: first.baseURL ?? "" };
		expect(getAgentModel).toHaveBeenLastCalledWith(
			expectedProvider,
			systemConfig && { ...systemConfig, ...expectedProvider, endpoints: prioritized ?? endpoints },
		);
		if (!prioritized) expect(vi.mocked(getAgentModel).mock.lastCall?.[1]).toBe(systemConfig);
		expect(metadata).toEqual({ model: displayedModel ?? first.model, usage });
		const settings = vi.mocked(ToolLoopAgent).mock.lastCall?.[0];
		const tools = settings?.tools;
		expect(Boolean(tools?.lookup_online_sources)).toBe(research);
		expect(Boolean(tools?.read_public_url)).toBe(research);
		expect(Boolean(tools?.web_search)).toBe(nativeSearch);
		expect(tools).not.toHaveProperty("web_fetch");
		expect(toolModule.buildAgentInstructions).toHaveBeenLastCalledWith({
			webSearchTool: research ? "lookup_online_sources" : nativeSearch ? "web_search" : undefined,
			hasPublicUrlReader: research,
		});
		if (research) {
			expect(settings?.instructions).toContain("Use lookup_online_sources");
			expect(settings?.instructions).toContain("Use read_public_url");
			expect(settings?.instructions).not.toMatch(/web_search|web_fetch/);
		} else if (nativeSearch) {
			expect(settings?.instructions).toContain("Use web_search");
			expect(settings?.instructions).not.toMatch(/lookup_online_sources|read_public_url|web_fetch/);
		} else expect(settings?.instructions).toContain("Live web research is unavailable");
		expect(await settings?.prepareStep?.({ stepNumber: 0, messages: [] } as never)).toEqual({
			toolChoice: { type: "tool", toolName: "read_resume" },
			...(research ? { providerOptions: { deepseek: { thinking: { type: "disabled" } } } } : {}),
		});
		expect(await settings?.prepareStep?.({ stepNumber: 1, messages: [] } as never)).toEqual({});
		if (research) {
			const web = tools as ReturnType<typeof buildDeepSeekWebTools>;
			const transport = vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ results: [] }));
			const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
			try {
				const execution = { toolCallId: "tool-call", messages: [], context: {} };
				const query = "synthetic-sensitive-query";
				const url = "https://careers.example/synthetic-private-path";
				await web.lookup_online_sources.execute({ query }, execution);
				await web.read_public_url.execute({ url }, execution);
				await web.lookup_online_sources.execute({ query }, execution);
				const fetchPage = web.read_public_url.execute({ url }, execution);
				if (endpoints) await expect(fetchPage).rejects.toThrow("limit for this turn");
				else await expect(fetchPage).resolves.toMatchObject({ url });
				transport.mockResolvedValueOnce(new Response(`Sensitive upstream error: ${official.apiKey}`, { status: 403 }));
				await expect(web.lookup_online_sources.execute({ query }, execution)).rejects.toThrow(
					endpoints ? "limit for this turn" : "does not have permission",
				);
				expect(transport).toHaveBeenCalledTimes(endpoints ? 3 : 5);
				for (const [, init] of transport.mock.calls) {
					expect(new Headers(init?.headers).get("Authorization")).toBe(`Bearer ${official.apiKey}`);
				}
				const expectedLogs = [
					{ tool: "lookup_online_sources", ok: true },
					{ tool: "read_public_url", ok: true },
					{ tool: "lookup_online_sources", ok: true },
					{ tool: "read_public_url", ok: !endpoints },
					{ tool: "lookup_online_sources", ok: false },
				];
				expect(info).toHaveBeenCalledTimes(expectedLogs.length);
				for (const [index, args] of info.mock.calls.entries()) {
					expect(args).toHaveLength(1);
					expect(JSON.parse(String(args[0]))).toEqual({
						evt: "agent.tool",
						threadId: thread.id,
						...expectedLogs[index],
						durationMs: expect.any(Number),
					});
				}
				const logs = JSON.stringify(info.mock.calls);
				for (const sensitive of [
					query,
					url,
					official.apiKey,
					relay.apiKey,
					"synthetic-later",
					"Sensitive upstream error",
				])
					expect(logs).not.toContain(sensitive);
			} finally {
				transport.mockRestore();
				info.mockRestore();
			}
		}
	});
});

function buildAttachment(overrides: Record<string, unknown> = {}) {
	return {
		id: "attachment-1",
		userId: "user-1",
		threadId: "thread-1",
		messageId: null,
		storageKey: "uploads/user-1/agent/thread-1/attachment-1-note.txt",
		filename: "note.txt",
		mediaType: "text/plain",
		size: 5,
		createdAt: new Date("2026-05-01T00:00:00.000Z"),
		...overrides,
	};
}

function selectLimitResult(rows: unknown[]) {
	const limit = vi.fn(async () => rows);
	const where = vi.fn(() => ({ limit }));
	const from = vi.fn(() => ({ where }));
	return { from };
}

function selectWhereResult(rows: unknown[]) {
	const where = vi.fn(async () => rows);
	const from = vi.fn(() => ({ where }));
	return { from };
}

function selectOrderByResult(rows: unknown[]) {
	const orderBy = vi.fn(async () => rows);
	const where = vi.fn(() => ({ orderBy }));
	const from = vi.fn(() => ({ where }));
	return { from };
}

function selectForUpdateResult(rows: unknown[]) {
	const forUpdate = vi.fn(async () => rows);
	const where = vi.fn(() => ({ for: forUpdate }));
	const from = vi.fn(() => ({ where }));
	return { from };
}

describe("in-place assistant provider selection", () => {
	const input = { userId: "user-1", resumeId: "resume-1", aiProviderId: "personal" };
	const selectThread = (thread: ReturnType<typeof buildActiveThread>) => {
		const query = {
			from: () => query,
			leftJoin: () => query,
			where: () => query,
			orderBy: () => query,
			limit: async () => [thread],
		};
		return query;
	};
	it.each([null, "disabled", "test-failed"])(
		"reuses and rebinds a thread from %s to a tested personal provider",
		async (old) => {
			const { agentService } = await import("./service");
			const thread = buildActiveThread({
				aiProviderId: old,
				providerEnabled: old === "test-failed",
				providerTestStatus: old === "test-failed" ? "failure" : "success",
			});
			dbMock.select.mockReturnValue(selectThread(thread));
			const where = vi.fn(() => ({ returning: async () => [{ ...thread, aiProviderId: "personal" }] }));
			const set = vi.fn(() => ({ where }));
			dbMock.update.mockReturnValue({ set });
			aiProvidersServiceMock.getRunnableById.mockResolvedValue({ id: "personal", label: "My model" });
			const result = await agentService.threads.getOrCreateForResume(input);
			expect(aiProvidersServiceMock.getRunnableById).toHaveBeenCalledWith({ id: "personal", userId: "user-1" });
			expect(result).toMatchObject({ id: thread.id, aiProviderId: "personal", providerLabel: "My model" });
			expect(set).toHaveBeenCalledWith({ aiProviderId: "personal" });
			expect(where.mock.calls[0]).toEqual([
				expect.objectContaining({
					conditions: expect.arrayContaining([{ type: "isNull", value: "agent_threads.active_run_id" }]),
				}),
			]);
			expect(dbMock.insert).not.toHaveBeenCalled();
			expect(reserveQuotaMock).not.toHaveBeenCalled();
		},
	);
	it("reads the winning binding when another request starts a run before the switch", async () => {
		const { agentService } = await import("./service");
		dbMock.select
			.mockReturnValueOnce(selectThread(buildActiveThread({ aiProviderId: null })))
			.mockReturnValueOnce(selectThread(buildActiveThread({ aiProviderId: "winner", activeRunId: "run" })));
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({ id: "personal", label: "Personal" });
		dbMock.update.mockReturnValue({ set: () => ({ where: () => ({ returning: async () => [] }) }) });
		expect(await agentService.threads.getOrCreateForResume(input)).toMatchObject({
			aiProviderId: "winner",
			activeRunId: "run",
		});
	});
	it.each([
		{ aiProviderId: null, activeRunId: "running" },
		{ aiProviderId: "existing", providerEnabled: true, providerTestStatus: "success" },
	])("preserves a busy or healthy binding", async (fields) => {
		const { agentService } = await import("./service");
		dbMock.select.mockReturnValue(selectThread(buildActiveThread(fields)));
		expect(await agentService.threads.getOrCreateForResume(input)).toMatchObject({ aiProviderId: fields.aiProviderId });
		expect(dbMock.update).not.toHaveBeenCalled();
		expect(aiProvidersServiceMock.getRunnableById).not.toHaveBeenCalled();
	});
});

describe("agentService.threads.get", () => {
	it.each([true, false])(
		"checks ownership, enabled state and test success before allowing writes (runnable=%s)",
		async (runnable) => {
			const { agentService } = await import("./service");
			const provider = selectLimitResult(runnable ? [{ id: "provider-1" }] : []);
			dbMock.select
				.mockReturnValueOnce(selectLimitResult([buildActiveThread()]))
				.mockReturnValueOnce(selectOrderByResult([]))
				.mockReturnValueOnce(selectOrderByResult([]))
				.mockReturnValueOnce(selectOrderByResult([]))
				.mockReturnValueOnce(provider);
			resumeServiceMock.getById.mockResolvedValue({ id: "resume-1", isLocked: false });
			const detail = await agentService.threads.get({ id: "thread-1", userId: "user-1" });
			expect(detail.isReadOnly).toBe(!runnable);
			expect(provider.from().where).toHaveBeenCalledWith(
				expect.objectContaining({
					conditions: expect.arrayContaining([
						{ type: "eq", left: "ai_provider.user_id", right: "user-1" },
						{ type: "eq", left: "ai_provider.enabled", right: true },
						{ type: "eq", left: "ai_provider.test_status", right: "success" },
					]),
				}),
			);
		},
	);
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("returns isReadOnly: true when the thread is archived, even if the resume and provider are present", async () => {
		const archivedThread = buildArchivedThread();

		// First select call is `getThread` (limit), then three select calls for messages/actions/attachments (orderBy).
		const threadSelect = () => {
			const limit = vi.fn(async () => [archivedThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		};
		const emptyListSelect = () => {
			const orderBy = vi.fn(async () => []);
			const where = vi.fn(() => ({ orderBy }));
			const from = vi.fn(() => ({ where }));
			return { from };
		};

		dbMock.select
			.mockImplementationOnce(threadSelect)
			.mockImplementationOnce(emptyListSelect)
			.mockImplementationOnce(emptyListSelect)
			.mockImplementationOnce(emptyListSelect);

		resumeServiceMock.getById.mockResolvedValue({
			id: "resume-1",
			name: "Resume",
			data: {},
			updatedAt: new Date(),
		});

		const { agentService } = await import("./service");

		const result = await agentService.threads.get({ id: "thread-1", userId: "user-1" });

		expect(result.isReadOnly).toBe(true);
		expect(result.thread.status).toBe("archived");
		expect(result.resume).toEqual(expect.objectContaining({ id: "resume-1" }));
	});
});

describe("buildAttachmentModelParts", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("converts readable, image, supported binary, and unsupported attachments into model parts", async () => {
		const { buildAttachmentModelParts } = await import("./service");

		const imageBytes = new Uint8Array([1, 2, 3]);
		const pdfBytes = new Uint8Array([4, 5, 6]);
		const parts = buildAttachmentModelParts([
			{ attachment: buildAttachment(), data: new TextEncoder().encode("hello") },
			{
				attachment: buildAttachment({
					id: "image-1",
					filename: "photo.png",
					mediaType: "image/png",
					size: imageBytes.byteLength,
				}),
				data: imageBytes,
			},
			{
				attachment: buildAttachment({
					id: "pdf-1",
					filename: "portfolio.pdf",
					mediaType: "application/pdf",
					size: pdfBytes.byteLength,
				}),
				data: pdfBytes,
			},
			{
				attachment: buildAttachment({
					id: "zip-1",
					filename: "archive.zip",
					mediaType: "application/zip",
					size: 7,
				}),
				data: new Uint8Array([7]),
			},
		]);

		expect(parts).toEqual([
			expect.objectContaining({ type: "text", text: expect.stringContaining("hello") }),
			{ type: "image", image: imageBytes, mediaType: "image/png" },
			{ type: "file", data: pdfBytes, filename: "portfolio.pdf", mediaType: "application/pdf" },
			expect.objectContaining({ type: "text", text: expect.stringContaining("archive.zip") }),
		]);
	});
});

describe("agentService.messages.send", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("strips forged agent attachment UI parts when no attachment IDs are selected", async () => {
		const activeThread = buildActiveThread();
		const persistedMessage = {
			id: "message-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: {
				id: "ui-message-1",
				role: "user",
				parts: [{ type: "text", text: "Use this file" }],
			},
		};
		const insertValues: unknown[] = [];

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 1 }]))
			.mockImplementationOnce(() => selectOrderByResult([persistedMessage]));

		dbMock.insert.mockReturnValue({
			values: vi.fn((value) => {
				insertValues.push(value);
				return { returning: vi.fn(async () => [persistedMessage]) };
			}),
		});
		dbMock.update.mockReturnValue({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) });

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([
			{ role: "user", content: [{ type: "text", text: "Use this file" }] },
		]);
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({ toUIMessageStream: vi.fn(() => new ReadableStream()) }));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			message: {
				id: "ui-message-1",
				role: "user",
				parts: [
					{ type: "text", text: "Use this file" },
					{
						type: "file",
						url: "agent-attachment:foreign-attachment",
						mediaType: "text/plain",
						filename: "forged.txt",
					},
				],
				// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			} as any,
		});

		expect(insertValues).toEqual([
			expect.objectContaining({
				uiMessage: expect.objectContaining({
					parts: [{ type: "text", text: "Use this file" }],
				}),
			}),
		]);
		const agentSettings = vi.mocked(ToolLoopAgent).mock.calls[0]?.[0];
		expect(agentSettings).toBeDefined();
		const prepareStep = agentSettings?.prepareStep;
		expect(prepareStep).toBeDefined();
		expect(await prepareStep?.({ stepNumber: 0, messages: [] } as never)).toMatchObject({
			toolChoice: { type: "tool", toolName: "read_resume" },
		});
		expect(await prepareStep?.({ stepNumber: 1, messages: [] } as never)).not.toHaveProperty("toolChoice");
	});

	it("stores snapshotData and applies a valid JSON Patch guarded by the pre-read timestamp", async () => {
		const activeThread = buildActiveThread();
		const persistedMessage = {
			id: "message-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: {
				id: "ui-message-1",
				role: "user",
				parts: [{ type: "text", text: "Add a custom field" }],
			},
		};

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 1 }]))
			.mockImplementationOnce(() => selectOrderByResult([persistedMessage]));

		dbMock.insert.mockReturnValue({
			values: vi.fn(() => ({ returning: vi.fn(async () => [persistedMessage]) })),
		});
		dbMock.update.mockReturnValue({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) });

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [
			{ convertToModelMessages, ToolLoopAgent },
			{ agentStreamLifecycle },
			{ buildAgentTools },
			{ streamToEventIterator },
		] = await Promise.all([import("ai"), import("./streams"), import("./tools"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([
			{ role: "user", content: [{ type: "text", text: "Add a custom field" }] },
		]);
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({ toUIMessageStream: vi.fn(() => new ReadableStream()) }));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			message: {
				id: "ui-message-1",
				role: "user",
				parts: [{ type: "text", text: "Add a custom field" }],
				// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			} as any,
		});

		const beforeData = { basics: { customFields: [] } };
		const beforeUpdatedAt = new Date("2026-05-01T00:00:00.000Z");
		const patchedUpdatedAt = new Date("2026-05-02T00:00:00.000Z");
		const operations = [
			{ op: "add", path: "/basics/customFields/-", value: { id: "field-1", icon: "phosphor", text: "x", link: "" } },
		];
		const insertValues: unknown[] = [];

		const patchedData = { basics: { customFields: [{ id: "field-1" }] } };
		resumeServiceMock.getById.mockResolvedValue({ data: beforeData, updatedAt: beforeUpdatedAt });
		resumeServiceMock.patchInTransaction.mockResolvedValue({
			id: "resume-1",
			updatedAt: patchedUpdatedAt,
			data: patchedData,
		});
		dbMock.insert.mockReturnValue({
			values: vi.fn((value) => {
				insertValues.push(value);
				return {
					returning: vi.fn(async () => [
						{
							id: "action-1",
							...value,
							messageId: null,
							revertedAt: null,
							revertMessage: null,
							createdAt: patchedUpdatedAt,
							updatedAt: patchedUpdatedAt,
						},
					]),
				};
			}),
		});

		const toolConfig = vi.mocked(buildAgentTools).mock.calls.at(-1)?.[0];
		// biome-ignore lint/suspicious/noExplicitAny: captured mocked tool config has intentionally loose handler types
		const result = await (toolConfig as any).handlers.applyResumePatch({ title: "Append field", operations });

		expect(resumeServiceMock.patchInTransaction).toHaveBeenCalledWith(dbMock, {
			id: "resume-1",
			userId: "user-1",
			operations,
			expectedUpdatedAt: beforeUpdatedAt,
		});
		expect(insertValues).toContainEqual(
			expect.objectContaining({
				operations,
				snapshotData: beforeData,
				baseUpdatedAt: beforeUpdatedAt,
				appliedUpdatedAt: patchedUpdatedAt,
			}),
		);
		expect(result).toEqual(
			expect.objectContaining({
				actionId: "action-1",
				resumeId: "resume-1",
				changedPaths: ["/basics/customFields/-"],
				resume: patchedData,
			}),
		);
	});

	it("rethrows a resume version conflict as a recoverable plain tool error", async () => {
		const activeThread = buildActiveThread();
		const persistedMessage = {
			id: "message-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "Edit" }] },
		};

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 1 }]))
			.mockImplementationOnce(() => selectOrderByResult([persistedMessage]));
		dbMock.insert.mockReturnValue({
			values: vi.fn(() => ({ returning: vi.fn(async () => [persistedMessage]) })),
		});
		dbMock.update.mockReturnValue({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) });

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [
			{ convertToModelMessages, ToolLoopAgent },
			{ agentStreamLifecycle },
			{ buildAgentTools },
			{ streamToEventIterator },
		] = await Promise.all([import("ai"), import("./streams"), import("./tools"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([{ role: "user", content: [{ type: "text", text: "Edit" }] }]);
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({ toUIMessageStream: vi.fn(() => new ReadableStream()) }));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "Edit" }] } as any,
		});

		resumeServiceMock.getById.mockResolvedValue({ data: {}, updatedAt: new Date("2026-05-01T00:00:00.000Z") });
		resumeServiceMock.patchInTransaction.mockRejectedValue(new ORPCError("RESUME_VERSION_CONFLICT"));

		const toolConfig = vi.mocked(buildAgentTools).mock.calls.at(-1)?.[0];
		// biome-ignore lint/suspicious/noExplicitAny: captured mocked tool config has intentionally loose handler types
		const applying = (toolConfig as any).handlers.applyResumePatch({
			title: "Edit",
			operations: [{ op: "replace", path: "/basics/name", value: "Bob" }],
		});

		await expect(applying).rejects.toThrowError("The resume changed while this edit was being prepared");
		await expect(applying).rejects.not.toBeInstanceOf(ORPCError);
	});

	it("persists canonical attachment UI parts, links selected attachments, and appends server-read model parts", async () => {
		const activeThread = buildActiveThread();
		const attachment = buildAttachment({
			filename: "canonical.txt",
			mediaType: "text/plain",
			size: 5,
		});
		const persistedMessage = {
			id: "message-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: {
				id: "ui-message-1",
				role: "user",
				parts: [
					{ type: "text", text: "Use this file" },
					{
						type: "file",
						url: "agent-attachment:attachment-1",
						mediaType: "text/plain",
						filename: "canonical.txt",
					},
				],
			},
		};
		const insertValues: unknown[] = [];
		const updateSets: unknown[] = [];

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([attachment]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 1 }]))
			.mockImplementationOnce(() => selectOrderByResult([persistedMessage]));

		dbMock.insert.mockReturnValue({
			values: vi.fn((value) => {
				insertValues.push(value);
				return { returning: vi.fn(async () => [persistedMessage]) };
			}),
		});
		dbMock.update.mockImplementation(() => ({
			set: vi.fn((value) => {
				updateSets.push(value);
				return {
					where: vi.fn(() => ({
						returning: vi.fn(async () => [{ id: "attachment-1" }]),
					})),
				};
			}),
		}));

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);
		storageServiceMock.read.mockResolvedValue({ data: new TextEncoder().encode("hello"), contentType: "text/plain" });

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		const streamMock = vi.fn(async () => ({
			toUIMessageStream: vi.fn(() => new ReadableStream()),
		}));
		vi.mocked(convertToModelMessages).mockResolvedValue([
			{ role: "user", content: [{ type: "text", text: "Use this file" }] },
		]);
		class MockToolLoopAgent {
			stream = streamMock;
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			message: {
				id: "ui-message-1",
				role: "user",
				parts: [
					{ type: "text", text: "Use this file" },
					{
						type: "file",
						url: "agent-attachment:attachment-1",
						mediaType: "application/octet-stream",
						filename: "forged-name.bin",
					},
				],
				// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			} as any,
			attachmentIds: ["attachment-1"],
		});

		expect(insertValues).toEqual([
			expect.objectContaining({
				uiMessage: expect.objectContaining({
					parts: [
						{ type: "text", text: "Use this file" },
						{
							type: "file",
							url: "agent-attachment:attachment-1",
							mediaType: "text/plain",
							filename: "canonical.txt",
						},
					],
				}),
			}),
		]);
		expect(updateSets).toContainEqual({ messageId: "message-1" });
		expect(streamMock).toHaveBeenCalledWith(
			expect.objectContaining({
				messages: [
					{
						role: "user",
						content: [
							{ type: "text", text: "Use this file" },
							expect.objectContaining({ type: "text", text: expect.stringContaining("hello") }),
						],
					},
				],
			}),
		);
	});

	it("merges an answered ask-user-question tool result into the existing assistant message", async () => {
		const activeThread = buildActiveThread();
		const userMessage = {
			id: "message-user-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: {
				id: "ui-user-1",
				role: "user",
				parts: [{ type: "text", text: "Change the name" }],
			},
		};
		const unansweredAssistantMessage = {
			id: "message-assistant-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "assistant",
			status: "completed",
			sequence: 1,
			uiMessage: {
				id: "ui-assistant-1",
				role: "assistant",
				parts: [
					{
						type: "tool-ask_user_question",
						toolCallId: "call-1",
						state: "input-available",
						input: {
							question: "How broadly should I rename?",
							choices: ["Only change the main resume header name"],
						},
					},
				],
			},
		};
		const answeredAssistantMessage = {
			...unansweredAssistantMessage,
			uiMessage: {
				...unansweredAssistantMessage.uiMessage,
				parts: [
					{
						type: "tool-ask_user_question",
						toolCallId: "call-1",
						state: "output-available",
						input: {
							question: "How broadly should I rename?",
							choices: ["Only change the main resume header name"],
						},
						output: "Only change the main resume header name",
						callProviderMetadata: { openai: { itemId: "fc_duplicate_item" } },
						resultProviderMetadata: { openai: { itemId: "fc_duplicate_item" } },
					},
				],
			},
		};
		const answeredAssistantModelInput = {
			...answeredAssistantMessage.uiMessage,
			parts: [
				{
					type: "tool-ask_user_question",
					toolCallId: "call-1",
					state: "output-available",
					input: {
						question: "How broadly should I rename?",
						choices: ["Only change the main resume header name"],
					},
					output: "Only change the main resume header name",
				},
			],
		};
		const updateSets: unknown[] = [];

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectOrderByResult([userMessage, unansweredAssistantMessage]))
			.mockImplementationOnce(() => selectOrderByResult([userMessage, answeredAssistantMessage]));

		dbMock.update.mockImplementation(() => ({
			set: vi.fn((value) => {
				updateSets.push(value);
				return { where: vi.fn(async () => undefined) };
			}),
		}));

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([
			{ role: "user", content: [{ type: "text", text: "Change the name" }] },
			{
				role: "assistant",
				content: [{ type: "tool-call", toolCallId: "call-1", toolName: "ask_user_question", input: {} }],
			},
			{
				role: "tool",
				content: [
					{
						type: "tool-result",
						toolCallId: "call-1",
						toolName: "ask_user_question",
						output: "Only change the main resume header name",
					},
				],
			},
		] as never);
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({ toUIMessageStream: vi.fn(() => new ReadableStream()) }));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			message: {
				id: "ui-assistant-1",
				role: "assistant",
				parts: [
					{
						type: "tool-ask_user_question",
						toolCallId: "call-1",
						state: "output-available",
						input: {
							question: "How broadly should I rename?",
							choices: ["Only change the main resume header name"],
						},
						output: "Only change the main resume header name",
					},
				],
				// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			} as any,
		});

		expect(dbMock.insert).not.toHaveBeenCalled();
		expect(updateSets).toContainEqual(
			expect.objectContaining({
				uiMessage: expect.objectContaining({
					parts: [
						expect.objectContaining({
							type: "tool-ask_user_question",
							toolCallId: "call-1",
							state: "output-available",
							output: "Only change the main resume header name",
						}),
					],
				}),
			}),
		);
		expect(convertToModelMessages).toHaveBeenCalledWith([userMessage.uiMessage, answeredAssistantModelInput]);
	});

	// Regression (defect 8): a question continuation streams into the SAME uiMessage id; onFinish
	// must upsert the existing assistant row instead of inserting a duplicate row.
	it("continues the existing assistant row on a question continuation instead of inserting a duplicate", async () => {
		const activeThread = buildActiveThread();
		const userMessage = {
			id: "message-user-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: { id: "ui-user-1", role: "user", parts: [{ type: "text", text: "Change the name" }] },
		};
		const question = { question: "How broadly should I rename?", choices: ["Only the header"] };
		const unansweredAssistantMessage = {
			id: "message-assistant-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "assistant",
			status: "completed",
			sequence: 1,
			uiMessage: {
				id: "ui-assistant-1",
				role: "assistant",
				parts: [{ type: "tool-ask_user_question", toolCallId: "call-1", state: "input-available", input: question }],
			},
		};
		const answeredAssistantMessage = {
			...unansweredAssistantMessage,
			uiMessage: {
				...unansweredAssistantMessage.uiMessage,
				parts: [
					{
						type: "tool-ask_user_question",
						toolCallId: "call-1",
						state: "output-available",
						input: question,
						output: "Only the header",
					},
				],
			},
		};

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectOrderByResult([userMessage, unansweredAssistantMessage]))
			.mockImplementationOnce(() => selectOrderByResult([userMessage, answeredAssistantMessage]));
		dbMock.update.mockImplementation(() => ({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) }));

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "deepseek",
			model: "deepseek-flash",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([
			{ role: "user", content: [{ type: "text", text: "Change the name" }] },
		]);

		let uiStreamOptions: Record<string, unknown> | undefined;
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({
				toUIMessageStream: vi.fn((options: Record<string, unknown>) => {
					uiStreamOptions = options;
					return new ReadableStream();
				}),
			}));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockImplementation((_streamId, makeStream) => {
			(makeStream as () => unknown)();
			return Promise.resolve(new ReadableStream());
		});
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: answeredAssistantMessage.uiMessage as any,
		});

		const settings = vi.mocked(ToolLoopAgent).mock.lastCall?.[0];
		expect(await settings?.prepareStep?.({ stepNumber: 0, messages: [] } as never)).toEqual({});
		const onFinish = uiStreamOptions?.onFinish as (event: Record<string, unknown>) => Promise<void>;
		const continuedMessage = {
			...answeredAssistantMessage.uiMessage,
			parts: [...answeredAssistantMessage.uiMessage.parts, { type: "text", text: "Renamed the header." }],
		};
		await onFinish({ responseMessage: continuedMessage, isAborted: false, isContinuation: true, messages: [] });

		expect(messagesPersistenceMock.insertDraftAssistantMessage).not.toHaveBeenCalled();
		expect(dbMock.insert).not.toHaveBeenCalled();
		expect(messagesPersistenceMock.upsertAssistantUiMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				rowId: "message-assistant-1",
				status: "completed",
				message: expect.objectContaining({ id: "ui-assistant-1" }),
			}),
		);

		// Usage metadata is attached on the finish part only and carries the provider's model id.
		const messageMetadata = uiStreamOptions?.messageMetadata as (options: { part: Record<string, unknown> }) => unknown;
		expect(messageMetadata({ part: { type: "finish", totalUsage: { totalTokens: 42 } } })).toEqual({
			usage: { totalTokens: 42 },
			model: "deepseek-flash",
		});
		expect(messageMetadata({ part: { type: "text-delta" } })).toBeUndefined();
	});

	it("repairs legacy user-answer messages that followed an unresolved ask-user-question tool call", async () => {
		const activeThread = buildActiveThread();
		const firstUserMessage = {
			id: "message-user-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: {
				id: "ui-user-1",
				role: "user",
				parts: [{ type: "text", text: "Change the name" }],
			},
		};
		const unresolvedAssistantMessage = {
			id: "message-assistant-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "assistant",
			status: "completed",
			sequence: 1,
			uiMessage: {
				id: "ui-assistant-1",
				role: "assistant",
				parts: [
					{
						type: "tool-ask_user_question",
						toolCallId: "call-legacy",
						state: "input-available",
						input: {
							question: "How broadly should I rename?",
							choices: ["Only change the main resume header name"],
						},
					},
				],
			},
		};
		const legacyAnswerMessage = {
			id: "message-user-2",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 2,
			uiMessage: {
				id: "ui-user-2",
				role: "user",
				parts: [{ type: "text", text: "Only change the main resume header name" }],
			},
		};
		const retryMessage = {
			id: "message-user-3",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 3,
			uiMessage: {
				id: "ui-user-3",
				role: "user",
				parts: [{ type: "text", text: "Retry" }],
			},
		};
		const updateSets: unknown[] = [];

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 4 }]))
			.mockImplementationOnce(() =>
				selectOrderByResult([firstUserMessage, unresolvedAssistantMessage, legacyAnswerMessage, retryMessage]),
			);

		dbMock.insert.mockReturnValue({
			values: vi.fn(() => ({ returning: vi.fn(async () => [retryMessage]) })),
		});
		dbMock.update.mockImplementation(() => ({
			set: vi.fn((value) => {
				updateSets.push(value);
				return { where: vi.fn(async () => undefined) };
			}),
		}));

		claimActiveAgentRunMock.mockResolvedValue(true);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([{ role: "user", content: [{ type: "text", text: "Retry" }] }]);
		class MockToolLoopAgent {
			stream = vi.fn(async () => ({ toUIMessageStream: vi.fn(() => new ReadableStream()) }));
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: retryMessage.uiMessage as any,
		});

		expect(updateSets).toContainEqual(
			expect.objectContaining({
				uiMessage: expect.objectContaining({
					parts: [
						expect.objectContaining({
							type: "tool-ask_user_question",
							toolCallId: "call-legacy",
							state: "output-available",
							output: "Only change the main resume header name",
						}),
					],
				}),
			}),
		);
		expect(convertToModelMessages).toHaveBeenCalledWith([
			firstUserMessage.uiMessage,
			expect.objectContaining({
				parts: [
					expect.objectContaining({
						toolCallId: "call-legacy",
						state: "output-available",
						output: "Only change the main resume header name",
					}),
				],
			}),
			legacyAnswerMessage.uiMessage,
			retryMessage.uiMessage,
		]);
	});

	it("rejects malformed UI message parts before claiming a run", async () => {
		dbMock.select.mockImplementationOnce(() => selectLimitResult([buildActiveThread()]));
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});

		const { agentService } = await import("./service");

		const sending = agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: malformed fixture on purpose
			message: { id: "ui-message-1", role: "user", parts: [{ type: "text" }] } as any,
		});

		await expect(sending).rejects.toMatchObject({ code: "BAD_REQUEST", message: "Invalid UI message parts." });
		expect(claimActiveAgentRunMock).not.toHaveBeenCalled();
		expect(dbMock.insert).not.toHaveBeenCalled();
	});

	it("rejects malformed attachment IDs before persisting a message", async () => {
		dbMock.select.mockImplementationOnce(() => selectLimitResult([buildActiveThread()]));
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});

		const { agentService } = await import("./service");

		const sending = agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "Use this file" }] } as any,
			attachmentIds: [123],
		});

		await expect(sending).rejects.toBeInstanceOf(ORPCError);
		await expect(sending).rejects.toMatchObject({
			code: "AGENT_ATTACHMENTS_INVALID",
			status: 400,
		});
		expect(dbMock.insert).not.toHaveBeenCalled();
	});

	it("rejects attachments that are missing, foreign, or already linked before persisting a message", async () => {
		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([buildActiveThread()]))
			.mockImplementationOnce(() => selectWhereResult([]));

		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});

		const { agentService } = await import("./service");

		const sending = agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "Use this file" }] } as any,
			attachmentIds: ["foreign-or-linked-attachment"],
		});

		await expect(sending).rejects.toBeInstanceOf(ORPCError);
		await expect(sending).rejects.toMatchObject({
			code: "AGENT_ATTACHMENTS_UNAVAILABLE",
			status: 400,
		});
		expect(dbMock.insert).not.toHaveBeenCalled();
	});

	it("throws AGENT_THREAD_ARCHIVED when the underlying thread is archived", async () => {
		const archivedThread = buildArchivedThread();

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [archivedThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const { agentService } = await import("./service");

		const sending = agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: { id: "msg-1", role: "user", parts: [{ type: "text", text: "hi" }] } as any,
		});

		await expect(sending).rejects.toBeInstanceOf(ORPCError);
		await expect(sending).rejects.toMatchObject({ code: "AGENT_THREAD_ARCHIVED", status: 409 });

		// Ensure we never tried to claim a run or persist anything for an archived thread.
		expect(aiProvidersServiceMock.getRunnableById).not.toHaveBeenCalled();
	});
});

describe("agentService.messages.stop", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	// Regression: stop() must abort the run with an AbortError. A bare-string abort reason is not
	// recognized by the AI SDK as a cancellation, so its rejection escapes the background stream
	// pump and crashes the whole process with ERR_UNHANDLED_REJECTION.
	it("aborts the active run with an AbortError the AI SDK recognizes as a cancellation", async () => {
		const activeThread = buildActiveThread();
		const persistedMessage = {
			id: "message-1",
			userId: "user-1",
			threadId: "thread-1",
			role: "user",
			status: "completed",
			sequence: 0,
			uiMessage: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "hi" }] },
		};

		dbMock.select
			// send(): getThread, next sequence, message count, thread messages
			.mockImplementationOnce(() => selectLimitResult([activeThread]))
			.mockImplementationOnce(() => selectWhereResult([{ total: 1 }]))
			.mockImplementationOnce(() => selectOrderByResult([persistedMessage]))
			// stop(): getThread now reports the active run registered by send() (generateId() -> "test-id")
			.mockImplementationOnce(() =>
				selectLimitResult([buildActiveThread({ activeRunId: "test-id", activeStreamId: "test-id" })]),
			);

		dbMock.insert.mockReturnValue({
			values: vi.fn(() => ({ returning: vi.fn(async () => [persistedMessage]) })),
		});
		dbMock.update.mockReturnValue({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) });

		claimActiveAgentRunMock.mockResolvedValue(true);
		clearActiveAgentRunIfCurrentMock.mockResolvedValue(undefined);
		aiProvidersServiceMock.getRunnableById.mockResolvedValue({
			id: "provider-1",
			provider: "openai",
			model: "gpt-5",
			apiKey: "secret",
			baseURL: null,
		});
		aiProvidersServiceMock.markUsed.mockResolvedValue(undefined);

		const [{ convertToModelMessages, ToolLoopAgent }, { agentStreamLifecycle }, { streamToEventIterator }] =
			await Promise.all([import("ai"), import("./streams"), import("@orpc/server")]);
		vi.mocked(convertToModelMessages).mockResolvedValue([{ role: "user", content: [{ type: "text", text: "hi" }] }]);

		let capturedSignal: AbortSignal | undefined;
		class MockToolLoopAgent {
			stream = vi.fn(({ abortSignal }: { abortSignal: AbortSignal }) => {
				capturedSignal = abortSignal;
				return { toUIMessageStream: vi.fn(() => new ReadableStream()) };
			});
		}
		vi.mocked(ToolLoopAgent).mockImplementation(MockToolLoopAgent as never);
		vi.mocked(agentStreamLifecycle.create).mockResolvedValue(new ReadableStream());
		vi.mocked(streamToEventIterator).mockReturnValue("iterator" as never);

		const { agentService } = await import("./service");

		await agentService.messages.send({
			threadId: "thread-1",
			userId: "user-1",
			// biome-ignore lint/suspicious/noExplicitAny: minimal fixture for unit test
			message: { id: "ui-message-1", role: "user", parts: [{ type: "text", text: "hi" }] } as any,
		});

		expect(capturedSignal).toBeDefined();
		expect(capturedSignal?.aborted).toBe(false);

		await agentService.messages.stop({ userId: "user-1", threadId: "thread-1" });

		expect(capturedSignal?.aborted).toBe(true);
		const reason = capturedSignal?.reason as Error;
		expect(reason).toBeInstanceOf(Error);
		expect(reason.name).toBe("AbortError");
		expect(reason.message).toBe("USER_STOPPED");
	});
});

describe("agentService.threads.archive", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("skips active-run cleanup when there is no active run", async () => {
		const idleThread = buildArchivedThread({
			status: "active",
			activeRunId: null,
			activeStreamId: null,
			archivedAt: null,
		});

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [idleThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const updateWhere = vi.fn(async () => undefined);
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		const { agentService } = await import("./service");

		await agentService.threads.archive({ id: "thread-1", userId: "user-1" });

		expect(clearActiveAgentRunIfCurrentMock).not.toHaveBeenCalled();
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "archived" }));
		expect(updateWhere).toHaveBeenCalled();
	});

	it("clears active-run state when an active run is present, then flips status", async () => {
		const activeThread = buildArchivedThread({
			status: "active",
			activeRunId: "run-1",
			activeStreamId: "stream-1",
			archivedAt: null,
		});

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [activeThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const updateWhere = vi.fn(async () => undefined);
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		clearActiveAgentRunIfCurrentMock.mockResolvedValue(undefined);

		const { agentService } = await import("./service");

		await agentService.threads.archive({ id: "thread-1", userId: "user-1" });

		expect(clearActiveAgentRunIfCurrentMock).toHaveBeenCalledWith({
			threadId: "thread-1",
			userId: "user-1",
			runId: "run-1",
			streamId: "stream-1",
		});
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "archived" }));
		expect(updateWhere).toHaveBeenCalled();
	});

	it("still flips status when clearActiveAgentRunIfCurrent throws", async () => {
		const activeThread = buildArchivedThread({
			status: "active",
			activeRunId: "run-2",
			activeStreamId: "stream-2",
			archivedAt: null,
		});

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [activeThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const updateWhere = vi.fn(async () => undefined);
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		clearActiveAgentRunIfCurrentMock.mockRejectedValue(new Error("boom"));
		const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

		const { agentService } = await import("./service");

		await agentService.threads.archive({ id: "thread-1", userId: "user-1" });

		expect(clearActiveAgentRunIfCurrentMock).toHaveBeenCalled();
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "archived" }));
		expect(consoleSpy).toHaveBeenCalled();

		consoleSpy.mockRestore();
	});
});

describe("agentService.threads.delete", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("throws NOT_FOUND when the thread does not belong to the user and skips destructive work", async () => {
		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => []);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const { agentService } = await import("./service");

		const deleting = agentService.threads.delete({ id: "thread-x", userId: "user-y" });

		await expect(deleting).rejects.toBeInstanceOf(ORPCError);
		await expect(deleting).rejects.toMatchObject({ code: "NOT_FOUND" });

		expect(storageServiceMock.delete).not.toHaveBeenCalled();
		expect(dbMock.delete).not.toHaveBeenCalled();
		expect(dbMock.update).not.toHaveBeenCalled();
	});

	it("proceeds with cleanup when the thread is owned by the user", async () => {
		const ownedThread = buildArchivedThread({
			id: "thread-own",
			userId: "user-own",
			status: "active",
			activeRunId: null,
			activeStreamId: null,
			archivedAt: null,
		});

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [ownedThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const deleteWhere = vi.fn(async () => undefined);
		dbMock.delete.mockReturnValue({ where: deleteWhere });

		const updateWhere = vi.fn(async () => undefined);
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		storageServiceMock.delete.mockResolvedValue(undefined);

		const { agentService } = await import("./service");

		await agentService.threads.delete({ id: "thread-own", userId: "user-own" });

		expect(dbMock.delete).toHaveBeenCalledBefore(storageServiceMock.delete as never);
		expect(updateSet).toHaveBeenCalledBefore(storageServiceMock.delete as never);
		expect(storageServiceMock.delete).toHaveBeenCalledWith("uploads/user-own/agent/thread-own");
		expect(dbMock.delete).toHaveBeenCalled();
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "deleted" }));
	});

	it("still completes when storage cleanup fails after the thread is soft-deleted", async () => {
		const ownedThread = buildArchivedThread({
			id: "thread-own",
			userId: "user-own",
			status: "active",
			activeRunId: null,
			activeStreamId: null,
			archivedAt: null,
		});

		dbMock.select.mockImplementation(() => {
			const limit = vi.fn(async () => [ownedThread]);
			const where = vi.fn(() => ({ limit }));
			const from = vi.fn(() => ({ where }));
			return { from };
		});

		const deleteWhere = vi.fn(async () => undefined);
		dbMock.delete.mockReturnValue({ where: deleteWhere });

		const updateWhere = vi.fn(async () => undefined);
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		storageServiceMock.delete.mockRejectedValue(new Error("storage unavailable"));

		const { agentService } = await import("./service");

		await expect(agentService.threads.delete({ id: "thread-own", userId: "user-own" })).resolves.toBeUndefined();
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "deleted" }));
	});
});

describe("agentService.actions.revert", () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	function buildAction(overrides: Record<string, unknown> = {}) {
		return {
			id: "action-1",
			userId: "user-1",
			threadId: "thread-1",
			messageId: null,
			resumeId: "resume-1",
			kind: "resume_patch",
			status: "applied",
			title: "Tighten summary",
			summary: null,
			operations: [{ op: "replace", path: "/basics/name", value: "Bob" }],
			snapshotData: { basics: { name: "Alice" } },
			baseUpdatedAt: new Date("2026-05-01T00:00:00.000Z"),
			appliedUpdatedAt: new Date("2026-05-02T00:00:00.000Z"),
			revertedAt: null,
			revertMessage: null,
			createdAt: new Date("2026-05-02T00:00:00.000Z"),
			updatedAt: new Date("2026-05-02T00:00:00.000Z"),
			...overrides,
		};
	}

	it("rolls back an applied action by restoring its snapshot and marks later applied actions rolled_back", async () => {
		const action = buildAction();
		const laterAction = buildAction({
			id: "action-2",
			appliedUpdatedAt: new Date("2026-05-03T00:00:00.000Z"),
			createdAt: new Date("2026-05-03T00:00:00.000Z"),
		});
		const updatedAction = { ...action, status: "rolled_back", revertedAt: new Date(), revertMessage: null };

		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([action]))
			.mockImplementationOnce(() =>
				selectForUpdateResult([
					{ data: action.snapshotData, updatedAt: laterAction.appliedUpdatedAt, isLocked: false },
				]),
			)
			.mockImplementationOnce(() => selectOrderByResult([laterAction, action]));

		const updateReturning = vi.fn(async () => [updatedAction]);
		const updateWhere = vi.fn(() => ({ returning: updateReturning }));
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });

		resumeServiceMock.patchInTransaction.mockResolvedValue({
			id: "resume-1",
			updatedAt: new Date("2026-05-03T00:00:00.000Z"),
		});

		const { agentService } = await import("./service");

		const result = await agentService.actions.revert({ id: "action-1", userId: "user-1" });

		expect(resumeServiceMock.patchInTransaction).toHaveBeenCalledWith(dbMock, {
			id: "resume-1",
			userId: "user-1",
			operations: [{ op: "replace", path: "", value: action.snapshotData }],
			expectedUpdatedAt: laterAction.appliedUpdatedAt,
		});
		expect(planAgentRollbackMock).toHaveBeenCalledWith(
			[
				{ snapshotData: action.snapshotData, operations: action.operations },
				{ snapshotData: laterAction.snapshotData, operations: laterAction.operations },
			],
			action.snapshotData,
			"reject",
		);
		expect(updateSet).toHaveBeenCalledWith(
			expect.objectContaining({
				status: "rolled_back",
				revertMessage: "This patch was rolled back when the resume was restored to an earlier state.",
			}),
		);
		expect(result.status).toBe("rolled_back");
	});

	it("reports overlapping edits without changing the action or resume, so the user can retry", async () => {
		const action = buildAction();
		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([action]))
			.mockImplementationOnce(() =>
				selectForUpdateResult([{ data: action.snapshotData, updatedAt: action.appliedUpdatedAt, isLocked: false }]),
			)
			.mockImplementationOnce(() => selectOrderByResult([action]));
		planAgentRollbackMock.mockReturnValue({ data: action.snapshotData, conflicts: ["/summary/content"] });

		const { agentService } = await import("./service");
		await expect(agentService.actions.revert({ id: action.id, userId: action.userId })).rejects.toMatchObject({
			code: "AGENT_ROLLBACK_CONFLICT",
			status: 409,
		});
		expect(resumeServiceMock.patchInTransaction).not.toHaveBeenCalled();
		expect(dbMock.update).not.toHaveBeenCalled();
	});

	it("restores conflicting fields only after the caller explicitly chooses that strategy", async () => {
		const action = buildAction();
		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([action]))
			.mockImplementationOnce(() =>
				selectForUpdateResult([{ data: action.snapshotData, updatedAt: action.appliedUpdatedAt, isLocked: false }]),
			)
			.mockImplementationOnce(() => selectOrderByResult([action]));
		planAgentRollbackMock.mockReturnValue({ data: action.snapshotData, conflicts: ["/summary/content"] });
		const updateWhere = vi.fn(() => ({ returning: async () => [{ ...action, status: "rolled_back" }] }));
		dbMock.update.mockReturnValue({ set: vi.fn(() => ({ where: updateWhere })) });
		resumeServiceMock.patchInTransaction.mockResolvedValue({ id: "resume-1", updatedAt: new Date() });
		const { agentService } = await import("./service");
		const result = await agentService.actions.revert({
			id: action.id,
			userId: action.userId,
			conflictStrategy: "restore-agent-fields",
		});
		expect(result.status).toBe("rolled_back");
		expect(planAgentRollbackMock).toHaveBeenCalledWith(
			[{ snapshotData: action.snapshotData, operations: action.operations }],
			action.snapshotData,
			"restore-agent-fields",
		);
		expect(resumeServiceMock.patchInTransaction).toHaveBeenCalled();
	});
	it("lets a previously conflicted action retry instead of leaving it permanently disabled", async () => {
		const action = buildAction({ status: "conflicted" });
		dbMock.select
			.mockImplementationOnce(() => selectLimitResult([action]))
			.mockImplementationOnce(() =>
				selectForUpdateResult([{ data: action.snapshotData, updatedAt: action.appliedUpdatedAt, isLocked: false }]),
			)
			.mockImplementationOnce(() => selectOrderByResult([action]));
		const updateWhere = vi.fn(() => ({ returning: async () => [{ ...action, status: "rolled_back" }] }));
		const updateSet = vi.fn(() => ({ where: updateWhere }));
		dbMock.update.mockReturnValue({ set: updateSet });
		resumeServiceMock.patchInTransaction.mockResolvedValue({
			id: "resume-1",
			updatedAt: new Date("2026-05-04T00:00:00.000Z"),
		});
		const { agentService } = await import("./service");
		const result = await agentService.actions.revert({ id: action.id, userId: "user-1" });
		expect(result.status).toBe("rolled_back");
		expect(updateSet).toHaveBeenCalledWith(expect.objectContaining({ status: "rolled_back" }));
	});

	it("returns the existing action unchanged when its status is already rolled_back", async () => {
		const action = buildAction({
			status: "rolled_back",
			revertedAt: new Date("2026-05-03T00:00:00.000Z"),
		});

		dbMock.select.mockImplementation(() => selectLimitResult([action]));

		const { agentService } = await import("./service");

		const result = await agentService.actions.revert({ id: "action-1", userId: "user-1" });

		expect(resumeServiceMock.patch).not.toHaveBeenCalled();
		expect(dbMock.update).not.toHaveBeenCalled();
		expect(result.status).toBe("rolled_back");
		expect(result.id).toBe("action-1");
	});

	it("throws AGENT_ROLLBACK_UNAVAILABLE when an applied legacy action has no snapshotData", async () => {
		const action = buildAction({ snapshotData: null });

		dbMock.select.mockImplementation(() => selectLimitResult([action]));

		const { agentService } = await import("./service");

		const reverting = agentService.actions.revert({ id: "action-1", userId: "user-1" });

		await expect(reverting).rejects.toBeInstanceOf(ORPCError);
		await expect(reverting).rejects.toMatchObject({ code: "AGENT_ROLLBACK_UNAVAILABLE", status: 400 });
		expect(resumeServiceMock.patch).not.toHaveBeenCalled();
	});

	it("throws AGENT_RESUME_GONE when the action has no resumeId", async () => {
		const action = buildAction({ resumeId: null });

		dbMock.select.mockImplementation(() => selectLimitResult([action]));

		const { agentService } = await import("./service");

		const reverting = agentService.actions.revert({ id: "action-1", userId: "user-1" });

		await expect(reverting).rejects.toBeInstanceOf(ORPCError);
		await expect(reverting).rejects.toMatchObject({ code: "AGENT_RESUME_GONE", status: 400 });
		expect(resumeServiceMock.patch).not.toHaveBeenCalled();
	});

	it("throws NOT_FOUND when no matching action is found", async () => {
		dbMock.select.mockImplementation(() => selectLimitResult([]));

		const { agentService } = await import("./service");

		const reverting = agentService.actions.revert({ id: "missing-id", userId: "user-1" });

		await expect(reverting).rejects.toBeInstanceOf(ORPCError);
		await expect(reverting).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(resumeServiceMock.patch).not.toHaveBeenCalled();
	});
});
