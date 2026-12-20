import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Activity,
  AlertCircle,
  Ban,
  CheckCircle2,
  CircleSlash,
  Clock,
  ExternalLink,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
  Timer,
  Workflow,
  XCircle,
} from "lucide-react";
import Card, { CardBody, CardHeader } from "./ui/Card.jsx";
import Button from "./ui/Button.jsx";
import Badge from "./ui/Badge.jsx";
import EmptyState from "./ui/EmptyState.jsx";
import Skeleton from "./ui/Skeleton.jsx";
import { pipelineApi, getApiErrorMessage } from "../api/client.js";
import {
  PIPELINE_STATUS_LABELS as STATUS_LABELS,
  formatDateTime,
  formatDuration,
} from "../utils/pipelines.js";

const EMPTY_OVERVIEW = {
  totalRuns: 0,
  successfulRuns: 0,
  failedRuns: 0,
  runningRuns: 0,
  queuedRuns: 0,
  cancelledRuns: 0,
  skippedRuns: 0,
};

function OverviewCard({ label, value, hint, icon: Icon, tone }) {
  return (
    <Card>
      <CardBody className="p-4 sm:p-5">
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs font-medium text-slate-400 uppercase tracking-wider">{label}</p>
          <Icon className={`w-5 h-5 ${tone}`} aria-hidden="true" />
        </div>
        <p className={`text-2xl font-bold ${tone}`}>{value}</p>
        {hint && <p className="text-xs text-slate-500 mt-1">{hint}</p>}
      </CardBody>
    </Card>
  );
}

function PipelinesSkeleton() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardBody className="p-5">
              <Skeleton className="h-3 w-24 mb-3" />
              <Skeleton className="h-7 w-12" />
            </CardBody>
          </Card>
        ))}
      </div>
      <Card>
        <CardBody className="p-4 space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </CardBody>
      </Card>
    </div>
  );
}

export default function PipelinesPanel() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await pipelineApi.list({ limit: 20 });
      const payload = res.data ?? res;
      setData({
        items: Array.isArray(payload?.items) ? payload.items : [],
        overview: { ...EMPTY_OVERVIEW, ...(payload?.overview || {}) },
        pagination: payload?.pagination || { total: 0 },
      });
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't load pipeline runs."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const handleRefresh = async () => {
    setSyncing(true);
    setError("");
    setNotice("");
    let syncNotice = "";

    try {
      const syncRes = await pipelineApi.sync();
      const sync = syncRes.data ?? syncRes;
      if (sync?.errors?.length) {
        const extra = sync.errors.length > 1 ? ` (+${sync.errors.length - 1} more)` : "";
        syncNotice = `${sync.errors[0].message}${extra}`;
      }
    } catch (err) {
      // Sync is best-effort; database data is still shown below.
      syncNotice = getApiErrorMessage(err, "Could not sync latest runs from GitHub.");
    }

    try {
      const res = await pipelineApi.list({ limit: 20 });
      const payload = res.data ?? res;
      setData({
        items: Array.isArray(payload?.items) ? payload.items : [],
        overview: { ...EMPTY_OVERVIEW, ...(payload?.overview || {}) },
        pagination: payload?.pagination || { total: 0 },
      });
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't load pipeline runs."));
    } finally {
      setSyncing(false);
      if (syncNotice) setNotice(syncNotice);
    }
  };

  const overview = data?.overview || EMPTY_OVERVIEW;
  const items = data?.items || [];
  const total = data?.pagination?.total ?? items.length;

  return (
    <section className="space-y-4" aria-label="CI/CD pipelines">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white flex items-center gap-2">
            <Workflow className="w-5 h-5 text-primary-400" aria-hidden="true" />
            CI/CD pipelines
          </h2>
          <p className="text-sm text-slate-400">
            Real GitHub Actions runs for your linked repositories.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleRefresh}
          loading={syncing}
          disabled={loading}
        >
          {!syncing && <RefreshCw className="w-4 h-4 mr-2" aria-hidden="true" />}
          Refresh
        </Button>
      </div>

      {notice && (
        <div
          role="status"
          className="flex items-start gap-3 p-3 rounded-lg bg-warning-500/10 border border-warning-500/20 text-sm text-warning-300"
        >
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 p-3 rounded-lg bg-error-500/10 border border-error-500/20 text-sm text-error-300"
        >
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {loading && !data ? (
        <PipelinesSkeleton />
      ) : (
        <>
          {/* Pipeline overview — counters computed by the backend from DB rows */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6">
            <OverviewCard
              label="Total runs"
              value={overview.totalRuns}
              hint="all recorded workflow runs"
              icon={History}
              tone="text-primary-400"
            />
            <OverviewCard
              label="Successful builds"
              value={overview.successfulRuns}
              hint="completed successfully"
              icon={CheckCircle2}
              tone="text-success-400"
            />
            <OverviewCard
              label="Failed builds"
              value={overview.failedRuns}
              hint="failed, timed out, or cancelled by error"
              icon={XCircle}
              tone="text-error-400"
            />
            <OverviewCard
              label="In progress"
              value={overview.runningRuns}
              hint={`${overview.queuedRuns} queued · ${overview.skippedRuns} skipped · ${overview.cancelledRuns} cancelled`}
              icon={overview.runningRuns > 0 ? Activity : Clock}
              tone="text-primary-400"
            />
          </div>

          <Card>
            <CardHeader className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-lg font-semibold text-white">Pipeline history</h3>
                <p className="text-xs text-slate-400">
                  Latest {Math.min(items.length, 20)} of {total} runs
                </p>
              </div>
              {data && total > items.length && (
                <span className="text-xs text-slate-500">Showing the 20 most recent runs</span>
              )}
            </CardHeader>
            <CardBody className="p-0">
              {items.length === 0 ? (
                <EmptyState
                  title="No pipeline runs yet"
                  description="Connect GitHub, push to a linked repository (or run the CI workflow on GitHub Actions), then click Refresh."
                  action={
                    <Button variant="secondary" onClick={handleRefresh} loading={syncing}>
                      {!syncing && <RefreshCw className="w-4 h-4 mr-2" aria-hidden="true" />}
                      Refresh
                    </Button>
                  }
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-navy-200">
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Workflow</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Repository</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Branch</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Commit</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Status</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Duration</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase">Executed</th>
                        <th scope="col" className="px-4 py-3 text-xs font-semibold text-slate-400 uppercase text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-navy-200/50">
                      {items.map((run) => (
                        <tr key={run.id} className="hover:bg-navy-100/30 transition-colors">
                          <td className="px-4 py-3 text-sm">
                            <Link
                              to={`/pipelines/${run.id}`}
                              className="font-medium text-white hover:text-primary-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                            >
                              {run.workflow_name || "Workflow"}
                            </Link>
                            {run.event && (
                              <p className="text-xs text-slate-500 mt-0.5">{run.event}</p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm">
                            <p className="text-slate-300">
                              {run.repository_full_name ||
                                (run.project?.repo_owner && run.project?.repo_name
                                  ? `${run.project.repo_owner}/${run.project.repo_name}`
                                  : "—")}
                            </p>
                            {run.project?.name && (
                              <p className="text-xs text-slate-500 mt-0.5">{run.project.name}</p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-300">
                            <span className="inline-flex items-center gap-1">
                              <GitBranch className="w-3 h-3 text-slate-500" aria-hidden="true" />
                              {run.ref || "—"}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-sm font-mono text-slate-400">
                            {run.commit_sha ? run.commit_sha.slice(0, 7) : "—"}
                          </td>
                          <td className="px-4 py-3">
                            <Badge
                              status={run.status}
                              label={STATUS_LABELS[run.status] || run.status || "unknown"}
                            />
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-400">
                            <span className="inline-flex items-center gap-1">
                              <Timer className="w-3 h-3 text-slate-500" aria-hidden="true" />
                              {formatDuration(run.duration_ms)}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-sm text-slate-400 whitespace-nowrap">
                            {formatDateTime(run.created_at)}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-2">
                              <Link
                                to={`/pipelines/${run.id}`}
                                className="text-xs text-primary-400 hover:text-primary-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded px-1"
                              >
                                Details
                              </Link>
                              {run.workflow_url && (
                                <a
                                  href={run.workflow_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Open ${run.workflow_name || "workflow"} on GitHub`}
                                  className="text-slate-400 hover:text-primary-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded p-1"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                                </a>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardBody>
          </Card>
        </>
      )}

      {/* Legend keeps status meanings explicit for students */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-slate-500">
        <span className="inline-flex items-center gap-1"><Loader2 className="w-3 h-3" aria-hidden="true" /> queued and in-progress runs update via webhook or Refresh</span>
        <span className="inline-flex items-center gap-1"><Ban className="w-3 h-3" aria-hidden="true" /> cancelled</span>
        <span className="inline-flex items-center gap-1"><CircleSlash className="w-3 h-3" aria-hidden="true" /> skipped</span>
      </div>
    </section>
  );
}
