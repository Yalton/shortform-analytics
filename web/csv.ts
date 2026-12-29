import type { DashboardCapabilities, LeaderboardItem, MetricCapability } from "./components/ContentTable.js";
import type { AccountFilterOption } from "./components/FilterBar.js";

const METRIC_COLUMNS = ["views", "engagementRate", "averageViewedPercentage", "viewsPerDay"] as const;
type MetricColumnKey = (typeof METRIC_COLUMNS)[number];
type CsvCell = string | number | null | undefined;

function visibleMetricColumns(capabilities: DashboardCapabilities): MetricColumnKey[] {
  return METRIC_COLUMNS.filter((key) =>
    Object.values(capabilities).some((provider) => provider.metrics[key]?.available === true),
  );
}

function firstCapability(capabilities: DashboardCapabilities, key: string): MetricCapability | undefined {
  for (const provider of Object.values(capabilities)) {
    const definition = provider.metrics[key];
    if (definition) return definition;
  }
  return undefined;
}

function metricCellValue(item: LeaderboardItem, key: MetricColumnKey): number | null | undefined {
  if (key === "engagementRate") return item.derived.engagementRate;
  if (key === "viewsPerDay") return item.derived.viewsPerDay;
  return item.metrics[key];
}

function protectSpreadsheetFormula(value: string): string {
  return /^[\t\r\n ]*[=+\-@]/.test(value) ? `'${value}` : value;
}

export function escapeCsvCell(value: CsvCell): string {
  if (value === null || value === undefined) return "";

  const text = typeof value === "string" ? protectSpreadsheetFormula(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function buildLeaderboardCsv(
  items: LeaderboardItem[],
  capabilities: DashboardCapabilities,
  accounts: AccountFilterOption[],
): string {
  const metricColumns = visibleMetricColumns(capabilities);
  const headers: CsvCell[] = [
    "Content ID",
    "Account",
    "Account ID",
    "Title",
    "Permalink",
    "Platform",
    "Content Type",
    "Classification",
    "Published",
    "Status",
    "Last synced",
    ...metricColumns.map((key) => firstCapability(capabilities, key)?.label ?? key),
    "Global directional view percentile",
  ];
  const accountNames = new Map(accounts.map((account) => [account.id, account.displayName]));
  const rows: CsvCell[][] = items.map((item) => [
    item.id,
    accountNames.get(item.accountId) ?? item.accountId,
    item.accountId,
    item.title,
    item.permalink,
    item.provider,
    item.contentType,
    item.classificationStatus,
    item.publishedAt,
    item.status,
    item.lastSyncedAt,
    ...metricColumns.map((key) => metricCellValue(item, key)),
    item.derived.percentileRank,
  ]);

  return [headers, ...rows].map((row) => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}

type CsvUrlApi = Pick<typeof URL, "createObjectURL" | "revokeObjectURL">;

export type CsvDownloadEnvironment = {
  document: Document;
  url: CsvUrlApi;
};

export function downloadCsv(
  filename: string,
  csv: string,
  environment?: CsvDownloadEnvironment,
): void {
  const ownerDocument = environment?.document ?? document;
  const urlApi = environment?.url ?? URL;
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const objectUrl = urlApi.createObjectURL(blob);
  const link = ownerDocument.createElement("a");

  link.href = objectUrl;
  link.download = filename;
  link.hidden = true;
  ownerDocument.body.appendChild(link);
  link.click();
  link.remove();
  urlApi.revokeObjectURL(objectUrl);
}
