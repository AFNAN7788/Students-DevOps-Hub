import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  FlaskConical,
  GitBranch,
  GitCommit,
  Play,
  RefreshCw,
  Server,
  Timer,
  Workflow,
  XCircle,
} from "lucide-react";
import Button from "../components/ui/Button.jsx";
import Card, { CardBody, CardHeader } from "../components/ui/Card.jsx";
import Badge from "../components/ui/Badge.jsx";
import Skeleton from "../components/ui/Skeleton.jsx";
import EmptyState from "../components/ui/EmptyState.jsx";
import { pipelineApi, getApiErrorMessage } from "../api/client.js";
import {
  PIPELINE_STATUS_LABELS,
  formatDateTime,
  formatDuration,
} from "../utils/pipelines.js";

function DetailRow({ label, children }) {
  return (
    <div className="flex items-start justify-between gap-4 py-2 border-b border-navy-200/40 last:border-b-0">
      <dt className="text-xs uppercase tracking-wider text-slate-500 flex-shrink-0">{label}</dt>
      <dd className="text-sm text-slate-300 text-right break-words min-w-0">{children}</dd>
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-4 w-32" />
      <Card>
        <CardBody className="p-6 space-y-3">
          <Skeleton className="h-4 w-40" />
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-4 w-56" />
        </CardBody>
      </Card>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i}>
            <CardBody className="p-5 space-y-3">
              <Skeleton className="h-4 w-32" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </CardBody>
          </Card>
        ))}
      </div>
    </div>
  );
}

export default function PipelineDetail() {
  const { id } = useParams();
  const [pipeline, setPipeline] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notFound, setNotFound] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    setNotFound(false);
    try {
      const res = await pipelineApi.get(id);
      setPipeline(res.data ?? res);
    } catch (err) {
      if (err?.response?.status === 404) {
        setNotFound(true);
      } else {
        setError(getApiErrorMessage(err, "Couldn't load this pipeline run."));
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading && !pipeline) {
    return (
      <div className="max-w-7xl mx-auto py-6">
        <DetailSkeleton />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="max-w-7xl mx-auto py-6">
        <Card>
          <CardBody className="p-0">
            <EmptyState
              title="Pipeline run not found"
              description="This run doesn't exist or you don't have access to it."
              action={
                <Link to="/dashboard">
                  <Button variant="primary">Back to dashboard</Button>
                </Link>
              }
            />
          </CardBody>
        </Card>
      </div>
    );
  }

  if (error && !pipeline) {
    return (
      <div className="max-w-7xl mx-auto py-6">
        <Card>
          <CardBody className="p-0">
            <EmptyState
              title="Couldn't load the pipeline run"
              description={error}
              action={
                <Button variant="primary" onClick={load}>
                  Try again
                </Button>
              }
            />
          </CardBody>
        </Card>
      </div>
    );
  }

  if (!pipeline) return null;

  const project = pipeline.project || {};
  const testReports = pipeline.test_reports || [];
  const deployments = pipeline.deployments || [];
  const repoFullName =
    pipeline.repository_full_name ||
    (project.repo_owner && project.repo_name ? `${project.repo_owner}/${project.repo_name}` : "—");

  return (
    <div className="max-w-7xl mx-auto py-6 space-y-6">
      <div className="flex items-center justify-between gap-3">
        <Link
          to="/dashboard"
          className="text-sm text-slate-400 hover:text-primary-400 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
        >
          <ArrowLeft className="w-4 h-4 mr-1 inline" aria-hidden="true" /> Back to dashboard
        </Link>
        <Button variant="ghost" size="sm" onClick={load} loading={loading}>
          {!loading && <RefreshCw className="w-3.5 h-3.5 mr-1.5 inline" aria-hidden="true" />}
          Refresh
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 p-3 rounded-lg bg-error-500/10 border border-error-500/20 text-sm text-error-300"
        >
          <AlertTriangle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Header */}
      <Card>
        <CardBody className="p-6 sm:p-8">
          <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-5">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 uppercase tracking-wider mb-2">
                <Badge
                  status={pipeline.status}
                  label={PIPELINE_STATUS_LABELS[pipeline.status] || pipeline.status}
                />
                {pipeline.conclusion && (
                  <span className="text-slate-500 normal-case">conclusion: {pipeline.conclusion}</span>
                )}
                {pipeline.event && <span className="text-slate-500 normal-case">trigger: {pipeline.event}</span>}
              </div>
              <h1 className="text-2xl sm:text-3xl font-bold text-white flex items-center gap-2 min-w-0">
                <Workflow className="w-6 h-6 text-primary-400 flex-shrink-0" aria-hidden="true" />
                <span className="truncate">{pipeline.workflow_name || "Workflow run"}</span>
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-400">
                <span>{repoFullName}</span>
                {project.id && (
                  <Link
                    to={`/projects/${project.id}`}
                    className="text-primary-400 hover:text-primary-300 transition-colors"
                  >
                    {project.name}
                  </Link>
                )}
              </div>
            </div>

            {pipeline.workflow_url && (
              <a
                href={pipeline.workflow_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-navy-200 text-sm text-slate-300 hover:border-navy-300 hover:text-white transition-colors flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
              >
                View on GitHub
                <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
              </a>
            )}
          </div>
        </CardBody>
      </Card>

      {/* Failure details — only real data from GitHub is shown */}
      {pipeline.status === "failed" && (
        <div
          role="alert"
          className="flex items-start gap-3 p-4 rounded-xl bg-error-500/10 border border-error-500/20 text-sm text-error-300"
        >
          <AlertTriangle className="w-5 h-5 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-semibold text-error-200">
              Build failed{pipeline.conclusion ? ` (${pipeline.conclusion})` : ""}
            </p>
            <p className="text-slate-300 mt-1">
              {pipeline.commit_msg
                ? `Last commit: ${pipeline.commit_msg}`
                : "The workflow run did not complete successfully."}
              {pipeline.workflow_url && (
                <>
                  {" "}Open the run on GitHub to inspect failing steps and logs.
                </>
              )}
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 md:gap-6">
        {/* Run summary */}
        <Card>
          <CardHeader className="flex items-center gap-2">
            <Play className="w-4 h-4 text-primary-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Run summary</h2>
          </CardHeader>
          <CardBody>
            <dl>
              <DetailRow label="Workflow">
                {pipeline.workflow_name || "—"}
                {pipeline.workflow_id && (
                  <span className="text-slate-500"> · id {pipeline.workflow_id}</span>
                )}
              </DetailRow>
              <DetailRow label="GitHub run id">
                <span className="font-mono">{pipeline.github_run_id || "—"}</span>
              </DetailRow>
              <DetailRow label="Run number">
                {pipeline.run_number != null ? `#${pipeline.run_number}` : "—"}
                {pipeline.run_attempt > 1 && (
                  <span className="text-slate-500"> (attempt {pipeline.run_attempt})</span>
                )}
              </DetailRow>
              <DetailRow label="Event / trigger">{pipeline.event || pipeline.trigger || "—"}</DetailRow>
              <DetailRow label="Status">
                <span className="inline-flex items-center gap-1.5">
                  {pipeline.status === "success" ? (
                    <CheckCircle2 className="w-4 h-4 text-success-400" aria-hidden="true" />
                  ) : pipeline.status === "failed" ? (
                    <XCircle className="w-4 h-4 text-error-400" aria-hidden="true" />
                  ) : (
                    <Clock className="w-4 h-4 text-slate-400" aria-hidden="true" />
                  )}
                  {PIPELINE_STATUS_LABELS[pipeline.status] || pipeline.status || "—"}
                </span>
              </DetailRow>
              <DetailRow label="Conclusion">{pipeline.conclusion || "—"}</DetailRow>
            </dl>
          </CardBody>
        </Card>

        {/* Source */}
        <Card>
          <CardHeader className="flex items-center gap-2">
            <GitCommit className="w-4 h-4 text-primary-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Source</h2>
          </CardHeader>
          <CardBody>
            <dl>
              <DetailRow label="Repository">{repoFullName}</DetailRow>
              <DetailRow label="Branch">
                <span className="inline-flex items-center gap-1">
                  <GitBranch className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                  {pipeline.ref || "—"}
                </span>
              </DetailRow>
              <DetailRow label="Commit SHA">
                <span className="font-mono text-xs break-all">{pipeline.commit_sha || "—"}</span>
              </DetailRow>
              <DetailRow label="Commit message">{pipeline.commit_msg || "—"}</DetailRow>
            </dl>
          </CardBody>
        </Card>

        {/* Timing */}
        <Card>
          <CardHeader className="flex items-center gap-2">
            <Timer className="w-4 h-4 text-primary-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Timing</h2>
          </CardHeader>
          <CardBody>
            <dl>
              <DetailRow label="Recorded">{formatDateTime(pipeline.created_at)}</DetailRow>
              <DetailRow label="Started">{formatDateTime(pipeline.started_at)}</DetailRow>
              <DetailRow label="Completed">{formatDateTime(pipeline.finished_at)}</DetailRow>
              <DetailRow label="Duration">{formatDuration(pipeline.duration_ms)}</DetailRow>
              <DetailRow label="Last updated">{formatDateTime(pipeline.updated_at)}</DetailRow>
            </dl>
          </CardBody>
        </Card>

        {/* Test reports */}
        <Card>
          <CardHeader className="flex items-center gap-2">
            <FlaskConical className="w-4 h-4 text-primary-400" aria-hidden="true" />
            <h2 className="font-semibold text-white">Test results</h2>
          </CardHeader>
          <CardBody>
            {testReports.length === 0 ? (
              <p className="text-sm text-slate-500">
                No test report is attached to this run. Test reports appear when the CI workflow uploads
                its test-summary artifact and the run is processed.
              </p>
            ) : (
              <ul className="space-y-4">
                {testReports.map((report) => {
                  const total = report.total ?? 0;
                  const passRate = total > 0 ? Math.round(((report.passed ?? 0) / total) * 100) : 0;
                  return (
                    <li key={report.id} className="p-4 rounded-xl border border-navy-200/70">
                      <div className="flex items-center justify-between gap-3 mb-3">
                        <div className="min-w-0">
                          <p className="font-medium text-white truncate">{report.name || "Test report"}</p>
                          <p className="text-xs text-slate-500">{total} tests</p>
                        </div>
                        <Badge status={report.status || "pending"} />
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-center text-xs">
                        <div className="p-2 rounded-lg bg-success-500/10">
                          <p className="font-semibold text-success-400">{report.passed ?? 0}</p>
                          <p className="text-[10px] uppercase text-slate-500">Passed</p>
                        </div>
                        <div className="p-2 rounded-lg bg-error-500/10">
                          <p className="font-semibold text-error-400">{report.failed ?? 0}</p>
                          <p className="text-[10px] uppercase text-slate-500">Failed</p>
                        </div>
                        <div className="p-2 rounded-lg bg-warning-500/10">
                          <p className="font-semibold text-warning-400">{report.skipped ?? 0}</p>
                          <p className="text-[10px] uppercase text-slate-500">Skipped</p>
                        </div>
                      </div>
                      {total > 0 && (
                        <div className="mt-3">
                          <div className="w-full h-1.5 rounded-full bg-navy-150 overflow-hidden" aria-hidden="true">
                            <div className="h-full bg-success-500" style={{ width: `${passRate}%` }} />
                          </div>
                          <p className="text-[11px] text-slate-500 mt-1">{passRate}% passed</p>
                        </div>
                      )}
                      {report.report_url && (
                        <a
                          href={report.report_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-primary-400 hover:text-primary-300 mt-3"
                        >
                          Open source run
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                        </a>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </CardBody>
        </Card>
      </div>

      {/* Deployments linked to this run */}
      <Card>
        <CardHeader className="flex items-center gap-2">
          <Server className="w-4 h-4 text-primary-400" aria-hidden="true" />
          <h2 className="font-semibold text-white">Deployments for this run</h2>
        </CardHeader>
        <CardBody className="p-0">
          {deployments.length === 0 ? (
            <p className="text-sm text-slate-500 p-5">No deployments are recorded for this run.</p>
          ) : (
            <div className="divide-y divide-navy-200/50">
              {deployments.map((dep) => (
                <div key={dep.id} className="p-4 flex flex-wrap items-center gap-3">
                  <span className="font-medium text-white capitalize">{dep.environment || "—"}</span>
                  <Badge status={dep.status} />
                  {dep.url && (
                    <a
                      href={dep.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-sm text-primary-400 hover:text-primary-300 truncate"
                    >
                      {dep.url}
                    </a>
                  )}
                  <span className="text-xs text-slate-500 ml-auto">{formatDateTime(dep.created_at)}</span>
                </div>
              ))}
            </div>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
