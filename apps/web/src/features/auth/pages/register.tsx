import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowRightIcon, EyeIcon, EyeSlashIcon } from "@phosphor-icons/react";
import { Link, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useToggle } from "usehooks-ts";
import z from "zod";
import { Alert, AlertDescription, AlertTitle } from "@reactive-resume/ui/components/alert";
import { Button } from "@reactive-resume/ui/components/button";
import { FormControl, FormItem, FormLabel, FormMessage } from "@reactive-resume/ui/components/form";
import { Input } from "@reactive-resume/ui/components/input";
import { toast } from "@reactive-resume/ui/components/toast";
import { authClient } from "@/libs/auth/client";
import { useAppForm } from "@/libs/tanstack-form";
import { SocialAuth } from "../components/social-auth";
import { getAuthErrorMessage } from "../error-message";
import { getOAuthSignInOptions, isOAuthRedirect } from "../redirect";

export const registerFormSchema = z.object({
	// Trimmed so an all-whitespace name cannot pass the minimum; the server stores what we send.
	// Min 2 so common two-character Chinese names (e.g. 王芳) can register.
	name: z
		.string()
		.trim()
		.min(2, { error: () => t`Name must be at least 2 characters.` })
		.max(64),
	username: z
		.string()
		.min(3, { error: () => t`Username must be at least 3 characters.` })
		.max(64)
		.trim()
		.toLowerCase()
		.regex(/^[a-z0-9._-]+$/, {
			// Resolved lazily at validation time so the active locale is used.
			error: () => t`Username can only contain lowercase letters, numbers, dots, hyphens and underscores.`,
		}),
	email: z
		.email({
			// Resolved lazily at validation time so the active locale is used.
			error: () => t`Enter a valid email address.`,
		})
		.toLowerCase(),
	password: z
		.string()
		.min(8, { error: () => t`Password must be at least 8 characters.` })
		.max(64),
});

type Props = {
	disableEmailAuth: boolean;
	smtpEnabled: boolean;
};

export function RegisterPage({ disableEmailAuth, smtpEnabled }: Props) {
	const { callbackURL, reauthenticate } = useSearch({ from: "/auth" });
	const [submitted, setSubmitted] = useState(false);
	const [showPassword, toggleShowPassword] = useToggle(false);

	const form = useAppForm({
		defaultValues: { name: "", username: "", email: "", password: "" },
		validators: { onSubmit: registerFormSchema },
		onSubmit: async ({ value }) => {
			const toastId = toast.add({ type: "loading", description: t`Signing up...` });

			const oauthOptions = getOAuthSignInOptions(callbackURL);
			const createPrompt = new URLSearchParams(oauthOptions.oauth_query).get("prompt")?.split(" ").includes("create");
			const { data, error } = await authClient.signUp.email({
				name: value.name,
				email: value.email,
				password: value.password,
				username: value.username,
				displayUsername: value.username,
				callbackURL: callbackURL ?? "/dashboard",
				...(!createPrompt ? oauthOptions : {}),
			});

			if (error) {
				toast.add({
					type: "error",
					description: getAuthErrorMessage(
						error,
						t({
							comment: "Fallback toast when account registration fails without a server error message",
							message: "Failed to create your account. Please try again.",
						}),
					),
					id: toastId,
				});
				return;
			}

			if (isOAuthRedirect(data)) return;
			if (createPrompt && oauthOptions.oauth_query) {
				const { oauthClient } = await import("@/libs/auth/oauth-client");
				const continuation = await oauthClient.continue({ created: true, oauth_query: oauthOptions.oauth_query });
				if (continuation.error) {
					toast.add({
						type: "error",
						description: getAuthErrorMessage(
							continuation.error,
							t({
								comment: "Fallback toast when the OAuth sign-in continuation fails",
								message: "Sign-in authorization failed. Please try again.",
							}),
						),
						id: toastId,
					});
					return;
				}
				if (isOAuthRedirect(continuation.data)) return;
			}
			setSubmitted(true);
			toast.close(toastId);
		},
	});

	if (submitted) return <PostSignupScreen smtpEnabled={smtpEnabled} />;

	return (
		<>
			<div className="space-y-1 text-center">
				<h1 className="font-semibold text-2xl tracking-tight">
					<Trans>Create a new account</Trans>
				</h1>

				<div className="text-muted-foreground">
					<Trans>
						Already have an account?{" "}
						<Button
							variant="link"
							nativeButton={false}
							className="h-auto gap-1.5 px-1! py-0"
							render={
								<Link to="/auth/login" search={{ callbackURL, reauthenticate }}>
									<Trans comment="Call-to-action link from registration page to login page">Sign in now</Trans>{" "}
									<ArrowRightIcon />
								</Link>
							}
						/>
					</Trans>
				</div>
			</div>

			{!disableEmailAuth && (
				<form
					className="space-y-6"
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						void form.handleSubmit();
					}}
				>
					<form.Field name="name">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans comment="Label for full name input on registration form">Name</Trans>
								</FormLabel>
								<FormControl
									render={
										<Input
											minLength={2}
											maxLength={64}
											autoComplete="section-register name"
											placeholder={t({
												comment: "Example full name placeholder on registration form",
												message: "John Doe",
											})}
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => field.handleChange(event.target.value)}
										/>
									}
								/>
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>

					<form.Field name="username">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans comment="Label for username input on registration form">Username</Trans>
								</FormLabel>
								<FormControl
									render={
										<Input
											minLength={3}
											maxLength={64}
											autoComplete="section-register username"
											placeholder={t({
												comment: "Example username placeholder on registration form",
												message: "john.doe",
											})}
											className="lowercase"
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => field.handleChange(event.target.value)}
										/>
									}
								/>
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>

					<form.Field name="email">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans comment="Label for email input on registration form">Email Address</Trans>
								</FormLabel>
								<FormControl
									render={
										<Input
											type="email"
											autoComplete="section-register email"
											placeholder={t({ id: "auth.placeholder.email", message: "john.doe@example.com" })}
											className="lowercase"
											name={field.name}
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => field.handleChange(event.target.value)}
										/>
									}
								/>
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>

					<form.Field name="password">
						{(field) => (
							<FormItem hasError={field.state.meta.isTouched && field.state.meta.errors.length > 0}>
								<FormLabel>
									<Trans comment="Label for password input on registration form">Password</Trans>
								</FormLabel>
								<div className="flex items-center gap-x-1.5">
									<FormControl
										render={
											<Input
												minLength={8}
												maxLength={64}
												type={showPassword ? "text" : "password"}
												autoComplete="section-register new-password"
												name={field.name}
												value={field.state.value}
												onBlur={field.handleBlur}
												onChange={(event) => field.handleChange(event.target.value)}
											/>
										}
									/>

									<Button
										size="icon"
										variant="ghost"
										onClick={toggleShowPassword}
										aria-label={
											showPassword
												? t({
														comment: "Accessible label for button that hides password in registration form",
														message: "Hide password",
													})
												: t({
														comment: "Accessible label for button that reveals password in registration form",
														message: "Show password",
													})
										}
									>
										{showPassword ? <EyeIcon /> : <EyeSlashIcon />}
									</Button>
								</div>
								<FormMessage errors={field.state.meta.errors} />
							</FormItem>
						)}
					</form.Field>

					<Button type="submit" className="w-full">
						<Trans comment="Primary action button label on registration form">Sign up</Trans>
					</Button>
				</form>
			)}

			<SocialAuth />
		</>
	);
}

type PostSignupScreenProps = {
	smtpEnabled: boolean;
};

function PostSignupScreen({ smtpEnabled }: PostSignupScreenProps) {
	const { callbackURL } = useSearch({ from: "/auth" });
	return (
		<>
			<div className="space-y-1 text-center">
				<h1 className="font-semibold text-2xl tracking-tight">
					<Trans>Account created</Trans>
				</h1>
				{smtpEnabled ? (
					<p className="text-muted-foreground">
						<Trans>
							Your verification email request has been submitted. Check your inbox and spam folder for a link to verify
							your account.
						</Trans>
					</p>
				) : (
					<p className="text-muted-foreground">
						<Trans>Your account is ready. Continue to your workspace.</Trans>
					</p>
				)}
			</div>

			{smtpEnabled && (
				<Alert>
					<AlertTitle>
						<Trans>This step is optional, but recommended.</Trans>
					</AlertTitle>
					<AlertDescription>
						<Trans>Verifying your email helps protect your account and confirms your contact address.</Trans>
					</AlertDescription>
				</Alert>
			)}

			<Button
				nativeButton={false}
				render={
					<a href={callbackURL ?? "/dashboard"}>
						<Trans comment="Button label to continue to dashboard after successful registration">Continue</Trans>{" "}
						<ArrowRightIcon />
					</a>
				}
			/>
		</>
	);
}
