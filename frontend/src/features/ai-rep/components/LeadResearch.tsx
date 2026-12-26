// What the AI found out about a lead before contacting them, and how it plans to pitch. Part of the lead page's AI card.
import type { AiRepResearch } from "../types";

const STATUS: Record<string, string> = {
  NO_WEBSITE: "No website is known, so the plan uses only what the CRM knows.",
  NOT_READ: "Their website could not be read, so the plan uses only what the CRM knows.",
};

const isWeb = (url: string) => /^https?:\/\//i.test(url);

export function LeadResearch({ research }: { research: AiRepResearch | null | undefined }) {
  if (!research?.status) return null;
  const lists: Array<[string, string[]]> = [
    ["May need (a guess)", research.guesses ?? []],
    ["Worth showing them", research.points ?? []],
    ["Still to find out", research.questions ?? []],
  ];
  return (
    <details className="ai-rep-research">
      <summary>Research and pitch plan</summary>
      <p>{research.summary || STATUS[research.status] || "Nothing was found."}</p>
      {research.facts?.length ? (
        <>
          <strong>From their website</strong>
          <ul>
            {research.facts.map((f) => (
              <li key={f.fact}>{f.fact} {isWeb(f.source) ? <a href={f.source} target="_blank" rel="noopener noreferrer">Source</a> : null}</li>
            ))}
          </ul>
        </>
      ) : null}
      {research.opener ? <><strong>How it plans to open</strong><p>{research.opener}</p></> : null}
      {lists.map(([title, items]) => (items.length ? <div key={title}><strong>{title}</strong><ul>{items.map((t) => <li key={t}>{t}</li>)}</ul></div> : null))}
    </details>
  );
}
