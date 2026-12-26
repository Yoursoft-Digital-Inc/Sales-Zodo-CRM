import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";

import { AuthShowcase } from "@/components/auth/AuthShowcase";
import { login, setAuthSession } from "@/features/auth";
import { getAuthLocation } from "@/features/auth/lib/auth-location";
import { useWorkspaceBranding } from "@/features/settings/context/workspace-branding";
import {
  APP_FEATURE_IDS,
  getFeatureAccessFromTenant,
  isOnboardingRequired,
  normalizeEnabledFeatures,
  setAvailableFeatures,
  setEnabledFeatures,
  setOnboardingCompleted,
} from "@/lib/enabled-features";

export const loginPageCss = `
  .zodo-signin-page,
  .zodo-signin-page * {
    box-sizing: border-box;
  }

  .zodo-signin-page {
    /* The sign-in page has its own fixed light palette; keep native controls
       (checkbox, autofill, scrollbars) light too when the app is in dark mode. */
    color-scheme: light;
    /* The global page-title rule colours every main h1 with --pl-ink, which turns
       near-white in dark mode; pin it so the page's headings stay dark. */
    --pl-ink: #0F172A;
    min-height: 100vh;
    width: 100%;
    overflow-x: hidden;
    background: #F5F7FB;
    color: #111827;
    display: flex;
    flex-direction: column;
    padding: 0 16px 12px;
    font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  .zodo-signin-page a {
    text-decoration: none;
    color: inherit;
  }

  .zodo-signin-page button {
    cursor: pointer;
    font-family: inherit;
  }

  .zodo-util-bar {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    padding: 10px 24px;
    height: 52px;
    background: transparent;
    width: 100%;
    max-width: 1360px;
    margin: 0 auto;
    flex-shrink: 0;
  }

  .zodo-util-logo {
    height: 30px;
    width: auto;
    display: block;
  }

  .zodo-util-logo-link {
    display: none;
  }

  .zodo-util-right {
    display: flex;
    align-items: center;
    gap: 20px;
  }

  .zodo-util-link {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    font-weight: 500;
    color: #374151;
    transition: color 0.2s;
    border: 0;
    background: transparent;
    padding: 0;
  }

  .zodo-util-link:hover:not(:disabled) {
    color: #1D4ED8;
  }

  .zodo-util-link:disabled {
    cursor: default;
  }

  .zodo-field-input[aria-invalid="true"] {
    border-color: #DC2626;
    background: #ffffff;
  }

  .zodo-field-error {
    margin: -8px 0 12px;
    font-size: 12px;
    color: #B91C1C;
  }

  .zodo-form-error {
    margin: 0 0 12px;
    padding: 9px 12px;
    border: 1px solid #FECACA;
    border-radius: 8px;
    background: #FEF2F2;
    color: #991B1B;
    font-size: 13px;
    line-height: 1.4;
  }

  .zodo-util-link svg {
    width: 15px;
    height: 15px;
    flex-shrink: 0;
  }

  .zodo-signin-main {
    flex: 1;
    display: grid;
    grid-template-columns: 52% 48%;
    width: 100%;
    max-width: 1360px;
    margin: 0 auto;
    height: auto;
    min-height: 0;
    border: 1px solid #E2E8F0;
    border-radius: 18px;
    overflow: hidden;
    background: #ffffff;
    box-shadow: 0 6px 28px rgba(15, 23, 42, 0.05);
  }

  .zodo-login-panel {
    display: flex;
    align-items: center;
    justify-content: flex-start;
    padding: 24px 48px;
    background: #ffffff;
    height: 100%;
  }

  .zodo-login-card {
    width: 100%;
    max-width: 470px;
    margin: 0 auto;
  }

  .zodo-login-heading {
    font-size: 28px;
    font-weight: 800;
    color: #0F172A;
    margin: 0 0 6px;
    letter-spacing: -0.02em;
  }

  .zodo-login-sub {
    font-size: 14px;
    color: #64748B;
    margin: 0 0 26px;
  }

  .zodo-field-label {
    display: block;
    font-size: 13px;
    font-weight: 700;
    color: #1F2937;
    margin-bottom: 6px;
  }

  .zodo-field-wrap {
    position: relative;
    margin-bottom: 14px;
  }

  .zodo-field-icon {
    position: absolute;
    left: 14px;
    top: 50%;
    transform: translateY(-50%);
    color: #64748B;
    pointer-events: none;
  }

  .zodo-field-icon svg {
    width: 17px;
    height: 17px;
  }

  .zodo-field-input {
    width: 100%;
    height: 46px;
    border: 1px solid #E2E8F0;
    border-radius: 9px;
    padding: 0 42px 0 40px;
    font-size: 14px;
    font-family: Inter, sans-serif;
    color: #111827;
    background: #F1F5F9;
    outline: none;
    transition: border-color 0.2s, box-shadow 0.2s, background 0.2s;
  }

  .zodo-field-input::placeholder {
    color: #94A3B8;
  }

  .zodo-field-input:focus {
    background: #ffffff;
    border-color: #2563EB;
    box-shadow: 0 0 0 3px rgba(37,99,235,0.12);
  }

  .zodo-eye-toggle {
    position: absolute;
    right: 13px;
    top: 50%;
    transform: translateY(-50%);
    background: none;
    border: none;
    padding: 4px;
    color: #94A3B8;
    cursor: pointer;
    display: flex;
    align-items: center;
    transition: color 0.2s;
  }

  .zodo-eye-toggle:hover {
    color: #374151;
  }

  .zodo-eye-toggle svg {
    width: 17px;
    height: 17px;
  }

  .zodo-options-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 16px;
  }

  .zodo-remember-label {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 13.5px;
    color: #334155;
    cursor: pointer;
    user-select: none;
    min-height: 44px;
  }

  .zodo-remember-checkbox {
    width: 16px;
    height: 16px;
    min-width: 16px !important;
    min-height: 16px !important;
    border-radius: 4px;
    border: 1.5px solid #CBD5E1;
    appearance: none;
    -webkit-appearance: none;
    background: #fff;
    cursor: pointer;
    position: relative;
    flex-shrink: 0;
    transition: background 0.2s, border-color 0.2s;
  }

  .zodo-remember-checkbox:checked {
    background: #2563EB;
    border-color: #2563EB;
  }

  .zodo-remember-checkbox:checked::after {
    content: "";
    position: absolute;
    left: 4.5px;
    top: 1.5px;
    width: 4px;
    height: 8px;
    border: 2px solid #fff;
    border-top: none;
    border-left: none;
    transform: rotate(45deg);
  }

  .zodo-forgot-link {
    font-size: 13.5px;
    font-weight: 600;
    color: #2563EB;
    transition: color 0.2s;
  }

  .zodo-forgot-link:hover {
    color: #1D4ED8;
  }

  .zodo-btn-login {
    width: 100%;
    height: 46px;
    background: #2563EB;
    color: #fff;
    font-size: 15.5px;
    font-weight: 700;
    border: none;
    border-radius: 9px;
    letter-spacing: 0.01em;
    transition: background 0.2s, transform 0.15s, box-shadow 0.2s;
    box-shadow: 0 2px 10px rgba(37,99,235,0.3);
    margin-bottom: 14px;
  }

  .zodo-btn-login:hover:not(:disabled) {
    background: #1D4ED8;
    transform: translateY(-1px);
    box-shadow: 0 4px 14px rgba(37,99,235,0.4);
  }

  .zodo-btn-login:disabled {
    cursor: not-allowed;
    opacity: 0.65;
  }

  .zodo-auth-switch {
    margin: -4px 0 14px;
    text-align: center;
    color: #6B7280;
    font-size: 13.5px;
  }

  .zodo-auth-switch a {
    color: #2563EB;
    font-weight: 700;
  }

  .zodo-secure-card {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
    background: #EFF6FF;
    border: 1px solid #BFDBFE;
    border-radius: 10px;
  }

  .zodo-secure-icon {
    flex-shrink: 0;
    margin-top: 1px;
  }

  .zodo-secure-icon svg {
    width: 18px;
    height: 18px;
    color: #2563EB;
  }

  .zodo-secure-title {
    font-size: 13px;
    font-weight: 700;
    color: #1D4ED8;
    margin-bottom: 2px;
  }

  .zodo-secure-desc {
    font-size: 12.5px;
    color: #4B5563;
    line-height: 1.45;
  }

  .zodo-site-footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 24px 0;
    height: 40px;
    background: transparent;
    width: 100%;
    max-width: 1360px;
    margin: 0 auto;
    flex-shrink: 0;
  }

  .zodo-footer-copy,
  .zodo-footer-link {
    font-size: 12px;
    color: #4e4e4e;
  }

  .zodo-footer-nav {
    display: flex;
    align-items: center;
    gap: 12px;
  }

  .zodo-footer-link {
    transition: color 0.2s;
  }

  .zodo-footer-link:hover {
    color: #1D4ED8;
  }

  .zodo-footer-dot {
    font-size: 11px;
    color: #4e4e4e;
  }

  /* Up to 1024px every control is at least 44px, so centre what is inside it. */
  @media (max-width: 1024px) {
    .zodo-eye-toggle { right: 0; justify-content: center; }
    .zodo-forgot-link { display: inline-flex; align-items: center; }
    .zodo-remember-label { margin-bottom: 0; }
    .zodo-footer-nav { align-items: center; }
    .zodo-footer-link { display: inline-flex; align-items: center; justify-content: center; }
  }

  @media (min-width: 861px) and (max-height: 860px) {
    .zodo-signin-page { padding: 0 8px 8px; }
    .zodo-signin-main { border-radius: 14px; }
    .zodo-login-panel { padding: 10px 36px; }
    .zodo-login-card { max-width: 440px; }
    .zodo-login-heading { font-size: 22px; margin-bottom: 3px; }
    .zodo-login-sub { font-size: 13px; margin-bottom: 14px; }
    .zodo-field-label { font-size: 12.5px; margin-bottom: 4px; }
    .zodo-field-wrap { margin-bottom: 9px; }
    .zodo-field-input { height: 40px; font-size: 13.5px; border-radius: 8px; }
    .zodo-field-icon { left: 12px; }
    .zodo-field-icon svg { width: 15px; height: 15px; }
    .zodo-eye-toggle { right: 11px; }
    .zodo-eye-toggle svg { width: 15px; height: 15px; }
    .zodo-options-row { margin-bottom: 12px; }
    .zodo-remember-label { min-height: 30px; font-size: 12.5px; gap: 6px; margin-bottom: 0; }
    .zodo-forgot-link { font-size: 12.5px; }
    .zodo-btn-login { height: 40px; font-size: 14.5px; margin-bottom: 10px; }
    .zodo-auth-switch { font-size: 12.5px; margin: 0 0 10px; }
    .zodo-secure-card { padding: 8px 11px; gap: 8px; border-radius: 8px; }
    .zodo-secure-title { font-size: 12px; margin-bottom: 1px; }
    .zodo-secure-desc { font-size: 11.5px; line-height: 1.4; }
  }

  @media (min-width: 861px) and (max-height: 700px) {
    .zodo-login-heading { font-size: 20px; }
    .zodo-login-sub { margin-bottom: 10px; }
    .zodo-field-input { height: 38px; }
    .zodo-btn-login { height: 38px; }
    .zodo-secure-desc { font-size: 11px; }
  }

  @media (max-width: 860px) {
    .auth-showcase {
      display: none;
    }

    .zodo-signin-page {
      height: auto;
      min-height: 100vh;
      overflow-x: hidden;
      overflow-y: auto;
      padding: 0 12px 16px;
    }

    .zodo-util-bar {
      padding: 10px 8px;
      height: auto;
      min-height: 48px;
      justify-content: space-between;
    }

    .zodo-util-logo-link {
      display: block;
    }

    .zodo-signin-main {
      display: flex;
      flex-direction: column;
      flex: none;
      height: auto;
      min-height: auto;
      border-radius: 16px;
      margin: 0 auto;
      overflow: visible;
    }

    .zodo-login-panel {
      padding: 28px 20px;
      height: auto;
      justify-content: center;
      overflow-y: visible;
    }

    .zodo-login-card {
      max-width: 440px;
      width: 100%;
      margin: 0 auto;
    }

    .zodo-login-heading {
      font-size: 24px;
    }

    .zodo-login-sub {
      font-size: 14px;
      margin-bottom: 22px;
    }

    .zodo-field-input {
      height: 46px;
      font-size: 14px;
    }

    .zodo-btn-login {
      height: 46px;
      font-size: 15px;
    }

    .zodo-site-footer {
      flex-direction: column;
      gap: 8px;
      padding: 14px 16px 20px;
      height: auto;
      text-align: center;
    }
  }

  @media (max-width: 480px) {
    .zodo-signin-page { padding: 0 8px 12px; }
    .zodo-util-bar { padding: 8px 4px; }
    .zodo-util-logo { height: 26px; }
    .zodo-util-right { gap: 12px; }
    .zodo-util-link { font-size: 12px; }
    .zodo-signin-main { border-radius: 12px; }
    .zodo-login-panel { padding: 20px 14px; }
    .zodo-login-heading { font-size: 22px; }
    .zodo-login-sub { margin-bottom: 16px; }
    .zodo-field-label { font-size: 12.5px; }
    .zodo-field-input { height: 44px; font-size: 13.5px; }
    .zodo-options-row { margin-bottom: 14px; }
    .zodo-remember-label,
    .zodo-forgot-link { font-size: 12.5px; }
    .zodo-btn-login { height: 44px; font-size: 14.5px; }
    .zodo-secure-card { padding: 10px 12px; }
    .zodo-secure-title { font-size: 12.5px; }
    .zodo-secure-desc { font-size: 12px; }
    .zodo-site-footer { padding: 12px 8px 16px; }
    .zodo-footer-copy,
    .zodo-footer-link { font-size: 11px; }
    .zodo-footer-nav { gap: 8px 16px; flex-wrap: wrap; justify-content: center; }
    .zodo-footer-nav .zodo-footer-dot { display: none; }
    .zodo-remember-label { flex-shrink: 0; }
    .zodo-forgot-link { min-height: 44px; display: inline-flex; align-items: center; }
  }
`;

const STATIC_LOGIN_LOGO = "/landing/zodofavicon512by512.svg";
const REMEMBER_ME_PREFERENCE_KEY = "zodo:rememberMe";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function readRememberMePreference(): boolean {
  try {
    return localStorage.getItem(REMEMBER_ME_PREFERENCE_KEY) === "true";
  } catch {
    return false;
  }
}

function saveRememberMePreference(value: boolean): void {
  try {
    localStorage.setItem(REMEMBER_ME_PREFERENCE_KEY, value ? "true" : "false");
  } catch {
    // Storage can be blocked (private mode); the choice still applies to this sign-in.
  }
}

type LoginFieldErrors = { email?: string; password?: string };

function validateLoginFields(email: string, password: string): LoginFieldErrors {
  const errors: LoginFieldErrors = {};
  const trimmed = email.trim();
  if (!trimmed) errors.email = "Enter your email address.";
  else if (!EMAIL_PATTERN.test(trimmed)) errors.email = "Enter a valid email address, like name@company.com.";
  if (!password) errors.password = "Enter your password.";
  return errors;
}

export default function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { branding } = useWorkspaceBranding();
  const [email, setEmail] = useState(() => (searchParams.get("email") || "").trim().toLowerCase());
  const [password, setPassword] = useState("");
  // Unticked unless the user chose "Remember me" last time on this device.
  const [rememberMe, setRememberMe] = useState(readRememberMePreference);
  const [fieldErrors, setFieldErrors] = useState<LoginFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const logoUrl = branding?.logoUrl || STATIC_LOGIN_LOGO;
  const logoAlt = branding?.companyName || "ZODO Sales";

  const handleSignIn = async () => {
    const errors = validateLoginFields(email, password);
    setFieldErrors(errors);
    setFormError(null);
    if (errors.email || errors.password) {
      document.getElementById(errors.email ? "signin-email" : "signin-password")?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await login({
        email: email.trim().toLowerCase(),
        password,
        location: await getAuthLocation(),
      });

      const data = response?.data as Record<string, any> | undefined;
      const accessToken = data?.tokens?.accessToken;

      if (!response?.success || !accessToken) {
        throw new Error(response?.message || "Invalid credentials.");
      }

      saveRememberMePreference(rememberMe);
      setAuthSession({
        persist: rememberMe,
        accessToken,
        refreshToken: data?.tokens?.refreshToken,
        user: data?.user,
        employee: data?.employee,
        tenant: data?.tenant,
        permissions: data?.permissions,
      });

      const availableFeatures = getFeatureAccessFromTenant(data?.tenant) ?? [...APP_FEATURE_IDS];
      const enabledFeatures = normalizeEnabledFeatures((data?.tenant as any)?.enabledFeatures);
      setAvailableFeatures(availableFeatures);
      setEnabledFeatures(enabledFeatures.length > 0 ? enabledFeatures : availableFeatures);
      setOnboardingCompleted((data?.tenant as any)?.onboardingCompleted === true);

      navigate(isOnboardingRequired() ? "/onboarding" : "/dashboard", { replace: true });
    } catch (error: any) {
      // Shown inline above the button (not as a toast, which covered the security note).
      setFormError(error?.response?.data?.message || error?.message || "Unable to sign in right now.");
    } finally {
      setIsSubmitting(false);
    }
  };


  return (
    <div className="zodo-signin-page">
      <style>{loginPageCss}</style>

      <header className="zodo-util-bar">
        <Link to="/" className="zodo-util-logo-link" aria-label={`${logoAlt} home`}>
          <img src={logoUrl} alt={logoAlt} className="zodo-util-logo" />
        </Link>
        <div className="zodo-util-right">
          <Link to="/contact" className="zodo-util-link">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="10" />
              <path d="M9.09 9a3 3 0 1 1 5.82 1c0 2-3 2-3 4" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            Need help?
          </Link>
        </div>
      </header>

      <main className="zodo-signin-main">
        <AuthShowcase
          logoUrl={logoUrl}
          logoAlt={logoAlt}
          title={<>Drive More Sales.<br /><span>Grow Your Business.</span></>}
          text="ZODO Sales helps you manage leads, track opportunities and close deals, all in one place."
          points={["Every lead has an owner", "Every deal has a next step", "Every invoice gets its reminders"]}
        />

        <section className="zodo-login-panel">
          <div className="zodo-login-card">
            <h2 className="zodo-login-heading">Welcome back!</h2>
            <p className="zodo-login-sub">Log in to your ZODO Sales account</p>

            <form onSubmit={(event) => { event.preventDefault(); void handleSignIn(); }} noValidate>
              <label className="zodo-field-label" htmlFor="signin-email">Email address</label>
              <div className="zodo-field-wrap">
                <span className="zodo-field-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                    <polyline points="22,6 12,13 2,6" />
                  </svg>
                </span>
                <input
                  type="email"
                  id="signin-email"
                  name="email"
                  className="zodo-field-input"
                  placeholder="Enter your email address"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (fieldErrors.email) setFieldErrors((current) => ({ ...current, email: undefined }));
                  }}
                  aria-invalid={fieldErrors.email ? true : undefined}
                  aria-describedby={fieldErrors.email ? "signin-email-error" : undefined}
                  required
                />
              </div>
              {fieldErrors.email ? <p id="signin-email-error" className="zodo-field-error">{fieldErrors.email}</p> : null}

              <label className="zodo-field-label" htmlFor="signin-password">Password</label>
              <div className="zodo-field-wrap">
                <span className="zodo-field-icon">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
                    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                    <circle cx="12" cy="16" r="1.5" fill="currentColor" stroke="none" />
                    <path d="M12 16v2" stroke="currentColor" strokeLinecap="round" />
                  </svg>
                </span>
                <input
                  type={showPassword ? "text" : "password"}
                  id="signin-password"
                  name="password"
                  className="zodo-field-input"
                  placeholder="Enter your password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (fieldErrors.password) setFieldErrors((current) => ({ ...current, password: undefined }));
                  }}
                  aria-invalid={fieldErrors.password ? true : undefined}
                  aria-describedby={fieldErrors.password ? "signin-password-error" : undefined}
                  required
                />
                <button
                  type="button"
                  className="zodo-eye-toggle"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  onClick={() => setShowPassword((current) => !current)}
                >
                  {showPassword ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>

              {fieldErrors.password ? <p id="signin-password-error" className="zodo-field-error">{fieldErrors.password}</p> : null}

              <div className="zodo-options-row">
                <label className="zodo-remember-label" htmlFor="rememberMe">
                  <input
                    type="checkbox"
                    id="rememberMe"
                    className="zodo-remember-checkbox"
                    name="remember"
                    checked={rememberMe}
                    onChange={(event) => setRememberMe(event.target.checked)}
                  />
                  <span title="Keep me signed in on this device after the browser is closed">Remember me</span>
                </label>
                <Link to="/forgot-password" className="zodo-forgot-link">Forgot password?</Link>
              </div>

              {formError ? <p className="zodo-form-error" role="alert">{formError}</p> : null}

              <button type="submit" className="zodo-btn-login" disabled={isSubmitting} aria-busy={isSubmitting || undefined}>
                {isSubmitting ? "Logging in..." : "Log in"}
              </button>
            </form>

            <p className="zodo-auth-switch">
              Don&apos;t have an account? <Link to="/signup">Sign up</Link>
            </p>

            <div className="zodo-secure-card">
              <div className="zodo-secure-icon">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <polyline points="9 12 11 14 15 10" />
                </svg>
              </div>
              <div>
                <div className="zodo-secure-title">Your records stay in Canada</div>
                <div className="zodo-secure-desc">Customer records are stored on Canadian servers, and your password is never stored as plain text.</div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="zodo-site-footer">
        <p className="zodo-footer-copy">© {new Date().getFullYear()} ZODO Sales. All rights reserved.</p>
        <nav className="zodo-footer-nav" aria-label="Legal links">
          <Link to="/privacy-policy" className="zodo-footer-link">Privacy Policy</Link>
          <span className="zodo-footer-dot">•</span>
          <Link to="/terms-of-service" className="zodo-footer-link">Terms of Service</Link>
          <span className="zodo-footer-dot">•</span>
          <Link to="/contact" className="zodo-footer-link">Support</Link>
        </nav>
      </footer>
    </div>
  );
}
