ALTER TABLE events ADD COLUMN client_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_client_id ON events (client_id);
