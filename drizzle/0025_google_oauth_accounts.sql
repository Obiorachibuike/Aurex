CREATE TABLE IF NOT EXISTS google_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  subject text NOT NULL,
  email text NOT NULL,
  picture_url text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS google_accounts_subject_uq ON google_accounts (subject);
CREATE UNIQUE INDEX IF NOT EXISTS google_accounts_user_uq ON google_accounts (user_id);
CREATE INDEX IF NOT EXISTS google_accounts_email_idx ON google_accounts (email);
