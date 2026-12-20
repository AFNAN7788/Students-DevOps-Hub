-- CreateTable
CREATE TABLE "GithubConnection" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "github_id" TEXT,
    "login" TEXT NOT NULL,
    "name" TEXT,
    "avatar_url" TEXT,
    "html_url" TEXT,
    "access_token" TEXT NOT NULL,
    "scopes" TEXT,
    "connected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GithubConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GithubOAuthState" (
    "state" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GithubOAuthState_pkey" PRIMARY KEY ("state")
);

-- CreateIndex
CREATE UNIQUE INDEX "GithubConnection_user_id_key" ON "GithubConnection"("user_id");

-- CreateIndex
CREATE INDEX "GithubOAuthState_user_id_idx" ON "GithubOAuthState"("user_id");

-- CreateIndex
CREATE INDEX "GithubOAuthState_expires_at_idx" ON "GithubOAuthState"("expires_at");

-- AddForeignKey
ALTER TABLE "GithubConnection" ADD CONSTRAINT "GithubConnection_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GithubOAuthState" ADD CONSTRAINT "GithubOAuthState_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row level security: the Express API is the only writer (it holds the
-- encrypted token); direct Supabase clients may only read their own row.
-- OAuth state rows stay service-role only (no policies => no access).
ALTER TABLE public."GithubConnection"  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."GithubOAuthState"  ENABLE ROW LEVEL SECURITY;

CREATE POLICY "github_connection_owner_read"
  ON public."GithubConnection" FOR SELECT
  TO authenticated
  USING ((auth.uid())::text = user_id);
