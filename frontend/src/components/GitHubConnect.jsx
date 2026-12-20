import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitBranch,
  Github,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Unplug,
} from "lucide-react";
import Card, { CardBody, CardHeader } from "./ui/Card.jsx";
import Button from "./ui/Button.jsx";
import { githubApi, getApiErrorMessage } from "../api/client.js";

function formatDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString();
}

export default function GitHubConnect() {
  const [statusLoading, setStatusLoading] = useState(true);
  const [connected, setConnected] = useState(false);
  const [user, setUser] = useState(null);
  const [repositories, setRepositories] = useState(null);
  const [reposLoading, setReposLoading] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [error, setError] = useState("");
  const [searchParams] = useSearchParams();

  const oauthResult = searchParams.get("github");

  const loadStatus = useCallback(async () => {
    setStatusLoading(true);
    setError("");
    try {
      const res = await githubApi.status();
      const data = res.data ?? res;
      setConnected(Boolean(data.connected));
      setUser(data.user ?? null);
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't check your GitHub connection."));
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus]);

  const handleConnect = async () => {
    setConnecting(true);
    setError("");
    try {
      const res = await githubApi.connect();
      const data = res.data ?? res;
      if (!data?.url) throw new Error("The backend did not return a GitHub authorization URL.");
      window.location.assign(data.url);
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't start the GitHub connection."));
      setConnecting(false);
    }
  };

  const handleLoadRepositories = async () => {
    setReposLoading(true);
    setError("");
    try {
      const res = await githubApi.repos();
      const data = res.data ?? res;
      setRepositories(Array.isArray(data?.repositories) ? data.repositories : []);
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't load your repositories."));
    } finally {
      setReposLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    setError("");
    try {
      await githubApi.disconnect();
      setConnected(false);
      setUser(null);
      setRepositories(null);
    } catch (err) {
      setError(getApiErrorMessage(err, "Couldn't disconnect GitHub."));
    } finally {
      setDisconnecting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex items-center justify-center w-9 h-9 rounded-lg bg-navy-200 text-primary-400">
            <Github className="w-5 h-5" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-lg font-semibold text-white">GitHub integration</h2>
            <p className="text-xs text-slate-400">
              Connect your GitHub account to view repositories for your projects.
            </p>
          </div>
        </div>
        {!statusLoading && (
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${
              connected
                ? "bg-success-500/10 text-success-400 border-success-500/20"
                : "bg-navy-200/50 text-slate-400 border-navy-200"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${connected ? "bg-success-400" : "bg-slate-500"}`}
              aria-hidden="true"
            />
            {connected ? "Connected" : "Not connected"}
          </span>
        )}
      </CardHeader>

      <CardBody className="space-y-5">
        {connected && oauthResult === "connected" && (
          <div
            role="status"
            className="flex items-start gap-3 p-3 rounded-lg bg-success-500/10 border border-success-500/20 text-sm text-success-300"
          >
            <CheckCircle2 className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>GitHub connected successfully.</span>
          </div>
        )}

        {oauthResult === "error" && !connected && (
          <div
            role="alert"
            className="flex items-start gap-3 p-3 rounded-lg bg-error-500/10 border border-error-500/20 text-sm text-error-300"
          >
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" aria-hidden="true" />
            <span>GitHub authorization did not complete. You can try connecting again.</span>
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

        {statusLoading ? (
          <div className="flex items-center gap-2 text-sm text-slate-400" role="status">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            Checking GitHub connection…
          </div>
        ) : !connected ? (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
            <p className="text-sm text-slate-400">
              No GitHub account is connected yet. You will be sent to GitHub to approve access.
            </p>
            <Button onClick={handleConnect} loading={connecting} className="flex-shrink-0">
              <Github className="w-4 h-4 mr-2" aria-hidden="true" />
              Connect GitHub
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-center gap-3 min-w-0">
                {user?.avatar_url ? (
                  <img
                    src={user.avatar_url}
                    alt=""
                    className="w-12 h-12 rounded-full border border-navy-200 flex-shrink-0"
                  />
                ) : (
                  <div className="flex items-center justify-center w-12 h-12 rounded-full bg-navy-200 text-slate-400 flex-shrink-0">
                    <Github className="w-6 h-6" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0">
                  <p className="font-medium text-white truncate">{user?.name || user?.login || "GitHub user"}</p>
                  {user?.html_url ? (
                    <a
                      href={user.html_url}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 text-sm text-primary-400 hover:text-primary-300"
                    >
                      @{user.login}
                      <ExternalLink className="w-3 h-3" aria-hidden="true" />
                    </a>
                  ) : (
                    <p className="text-sm text-slate-400">@{user?.login}</p>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" onClick={handleLoadRepositories} loading={reposLoading}>
                  {!reposLoading && <RefreshCw className="w-4 h-4 mr-2" aria-hidden="true" />}
                  {repositories === null ? "Load repositories" : "Refresh repositories"}
                </Button>
                <Button variant="outline" onClick={handleDisconnect} loading={disconnecting}>
                  {!disconnecting && <Unplug className="w-4 h-4 mr-2" aria-hidden="true" />}
                  Disconnect
                </Button>
              </div>
            </div>

            {repositories === null ? (
              <p className="text-sm text-slate-500">
                Click Load Repositories to display your GitHub projects.
              </p>
            ) : repositories.length === 0 ? (
              <p className="text-sm text-slate-500">No repositories were found for this GitHub account.</p>
            ) : (
              <div className="border border-navy-200 rounded-lg divide-y divide-navy-200 max-h-96 overflow-y-auto">
                {repositories.map((repo) => (
                  <div key={repo.id} className="p-4 hover:bg-navy-200/20 transition-colors">
                    <div className="flex items-start justify-between gap-3">
                      <a
                        href={repo.html_url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="font-medium text-white hover:text-primary-300 truncate"
                      >
                        {repo.full_name}
                      </a>
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs border flex-shrink-0 ${
                          repo.private
                            ? "bg-navy-200/50 text-slate-300 border-navy-200"
                            : "bg-success-500/10 text-success-400 border-success-500/20"
                        }`}
                      >
                        {repo.private ? (
                          <Lock className="w-3 h-3" aria-hidden="true" />
                        ) : (
                          <Globe className="w-3 h-3" aria-hidden="true" />
                        )}
                        {repo.private ? "Private" : "Public"}
                      </span>
                    </div>

                    <p className="text-sm text-slate-400 mt-1 line-clamp-2">
                      {repo.description || "No description available."}
                    </p>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 text-xs text-slate-500">
                      <span>{repo.language || "—"}</span>
                      <span className="inline-flex items-center gap-1">
                        <GitBranch className="w-3 h-3" aria-hidden="true" />
                        {repo.default_branch || "—"}
                      </span>
                      <span>Updated {formatDate(repo.updated_at)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </CardBody>
    </Card>
  );
}
