-- Doc shares: static artifacts (HTML, Markdown, assets) served at /d/<slug>/.
-- Bytes live in R2 under d/<doc id>/<version>/<path>; a replace writes a new version and swaps it here.

-- Personal tokens for the cdn-share CLI. Only the SHA-256 of the token is stored.
CREATE TABLE api_token (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX api_token_user_id ON api_token(user_id);

CREATE TABLE doc (
  id TEXT NOT NULL PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
  title TEXT NOT NULL,
  entry TEXT NOT NULL,
  version TEXT NOT NULL,
  size INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX doc_owner_updated ON doc(owner_id, updated_at DESC);

CREATE TABLE doc_file (
  doc_id TEXT NOT NULL REFERENCES doc(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  etag TEXT NOT NULL,
  PRIMARY KEY (doc_id, path)
);
