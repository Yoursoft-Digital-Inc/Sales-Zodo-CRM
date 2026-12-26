import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import "./auth-showcase.css";

const LEAF = "M71 48.8221C71 48.0386 67.7029 48.2527 67.441 47.6832C67.179 47.1138 71.0945 42.4626 70.5251 41.4194C69.9556 40.3761 64.7327 42.7484 64.4036 42.2257C64.0756 41.7041 64.7361 38.2396 64.1667 37.8125C63.5972 37.3854 58.1875 43.4113 57.4279 42.7006C56.6694 41.9888 59.184 30.7423 58.6647 30.5168C58.1454 30.2913 54.7708 32.0714 54.3449 31.9768C53.9189 31.8812 51.2767 25 50.5 25C49.7233 25 47.0811 31.8812 46.6551 31.9757C46.2292 32.0702 42.8546 30.2901 42.3353 30.5156C41.816 30.7411 44.3306 41.9877 43.571 42.6995C42.8125 43.4113 37.4028 37.3854 36.8333 37.8125C36.2639 38.2396 36.9244 41.7041 36.5964 42.2257C36.2673 42.7473 31.0444 40.375 30.4749 41.4194C29.9055 42.4637 33.8221 47.1138 33.559 47.6832C33.2959 48.2527 30 48.0386 30 48.8221C30 49.6057 39.6099 54.7842 40.25 55.3947C40.8901 56.004 36.9313 58.5858 37.4973 59.0721C38.1533 59.637 41.8695 58.1269 49.3611 57.9822V64.8611C49.3611 65.1632 49.4811 65.4528 49.6947 65.6664C49.9083 65.88 50.1979 66 50.5 66C50.8021 66 51.0917 65.88 51.3053 65.6664C51.5189 65.4528 51.6389 65.1632 51.6389 64.8611V57.9822C59.1294 58.1269 62.8467 59.637 63.5027 59.0721C64.0676 58.5847 60.1099 56.004 60.75 55.3947C61.3901 54.7842 71 49.6046 71 48.8221Z";

/** The light panel beside the sign-in and sign-up forms, in the style of the public site. */
export function AuthShowcase({
  logoUrl = "/landing/zodofavicon512by512.svg",
  logoAlt = "ZODO Sales",
  title,
  text,
  points,
}: {
  logoUrl?: string;
  logoAlt?: string;
  title: ReactNode;
  text: string;
  points: string[];
}) {
  return (
    <section className="auth-showcase">
      <div className="auth-showcase-text">
        <Link to="/" aria-label={`${logoAlt} home`}>
          <img src={logoUrl} alt={logoAlt} className="auth-showcase-logo" />
        </Link>
        <h1>{title}</h1>
        <p>{text}</p>
        <ul>
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </div>
      <div className="auth-showcase-stage">
        <img
          className="auth-showcase-screen"
          src="/landing/signin-graphics/zodo-dashboard.webp"
          alt="The ZODO Sales dashboard, with revenue, new leads and deals won"
          width={1400}
          height={875}
        />
      </div>
      <p className="auth-showcase-canada">
        <svg viewBox="28 24 45 52" aria-hidden="true">
          <path d={LEAF} />
        </svg>
        <strong>Proudly Canadian</strong>
        <span>Customer records stored in Canada</span>
      </p>
    </section>
  );
}
