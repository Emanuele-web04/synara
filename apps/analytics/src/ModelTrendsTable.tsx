import type { ModelTrends } from "../hostUsage";
import { dayLabel, EmptyLine, Sparkline, TableWrap } from "./components";

const percent = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat("en", { signDisplay: "exceptZero", maximumFractionDigits: 2 });
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });

export function ModelTrendsTable({ trends }: { trends: ModelTrends }) {
  if (!trends.rows.length) return <EmptyLine text="No host model reports in this period." />;
  return (
    <section className="section" aria-labelledby="model-trends">
      <h3 id="model-trends" className="heading-20 section-head">
        Model trends
      </h3>
      <p className="chart-caption">
        {trends.previousFrom && trends.previousTo
          ? `Compared with ${dayLabel(trends.previousFrom)} – ${dayLabel(trends.previousTo, true)}. `
          : `Reports on ${trends.currentDays} of ${trends.count} days. Comparison requires reports every day in both periods. `}
        Change is in percentage points of all captured turns. Coverage shows how often token counts
        were available.
      </p>
      <TableWrap>
        <table className="data">
          <thead>
            <tr>
              <th scope="col">Provider / model</th>
              <th scope="col" className="num">
                Share
              </th>
              <th scope="col" className="num">
                Change
              </th>
              <th scope="col" className="num">
                Prior turns
              </th>
              <th scope="col" className="num">
                Turns
              </th>
              <th scope="col" className="num">
                Daily turns
              </th>
              <th scope="col" className="num">
                Tokens in / out
              </th>
              <th scope="col" className="num">
                Coverage in / out
              </th>
            </tr>
          </thead>
          <tbody>
            {trends.rows.map((row) => {
              const coverage = (samples: number) =>
                row.turns ? percent.format((100 * samples) / row.turns) + "%" : "—";
              return (
                <tr key={row.provider + "|" + row.model}>
                  <td>
                    {row.providerLabel} / {row.model === "other" ? "Other" : row.model}
                  </td>
                  <td className="num">
                    {row.share === null
                      ? "—"
                      : row.share > 0 && row.share < 0.01
                        ? "<0.01%"
                        : percent.format(row.share) + "%"}
                  </td>
                  <td className="num">
                    {row.changePoints === null ? "—" : signed.format(row.changePoints) + " pp"}
                  </td>
                  <td className="num">{row.previous?.toLocaleString() ?? "—"}</td>
                  <td className="num">{row.turns.toLocaleString()}</td>
                  <td className="num">
                    {row.daily ? (
                      <span
                        role="img"
                        aria-label={`Daily turns: ${row.daily.join(", ")}`}
                        title={row.daily.join(" · ")}
                      >
                        <Sparkline values={row.daily} />
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="num">
                    {row.inputTokens === null ? "—" : compact.format(row.inputTokens)} /{" "}
                    {row.outputTokens === null ? "—" : compact.format(row.outputTokens)}
                  </td>
                  <td className="num">
                    {coverage(row.inputSamples)} / {coverage(row.outputSamples)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </TableWrap>
    </section>
  );
}
