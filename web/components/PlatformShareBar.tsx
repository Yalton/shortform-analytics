import { formatCompact, providerColor, providerDisplayName } from "../format.js";

export type PlatformShareEntry = {
  id: string;
  provider: string;
  views: number | null;
};

export function ProviderPip({
  provider,
  showLabel = true,
  compact = false,
  label,
}: {
  provider: string;
  showLabel?: boolean;
  compact?: boolean;
  label?: string;
}) {
  return (
    <span className={`provider-pip${compact ? " compact" : ""}`}>
      <span
        className="provider-dot"
        style={{ backgroundColor: providerColor(provider) }}
        aria-hidden="true"
      />
      {showLabel ? <span>{label ?? providerDisplayName(provider)}</span> : null}
    </span>
  );
}

export function PlatformShareBar({ entries }: { entries: PlatformShareEntry[] }) {
  const withViews = entries.filter((entry) => entry.views !== null && entry.views > 0);
  const total = withViews.reduce((sum, entry) => sum + (entry.views ?? 0), 0);
  if (entries.length < 2) return null;

  const ordered = [...entries].sort((a, b) => (b.views ?? -1) - (a.views ?? -1) || a.provider.localeCompare(b.provider));
  const summary = ordered
    .map((entry) => `${providerDisplayName(entry.provider)} ${formatCompact(entry.views)}`)
    .join(" · ");

  return (
    <div className="platform-share" title={summary}>
      {total > 0 ? (
        <div className="platform-share-track" role="img" aria-label={`Platform view split: ${summary}`}>
          {ordered.filter((entry) => entry.views !== null && entry.views > 0).map((entry) => (
            <span
              key={entry.id}
              className="platform-share-seg"
              style={{
                width: `${((entry.views ?? 0) / total) * 100}%`,
                backgroundColor: providerColor(entry.provider),
              }}
            />
          ))}
        </div>
      ) : null}
      <div className="platform-share-caption">
        {ordered.map((entry) => (
          <span key={entry.id} className="platform-share-item">
            {providerDisplayName(entry.provider)} {formatCompact(entry.views)}
          </span>
        ))}
      </div>
    </div>
  );
}
