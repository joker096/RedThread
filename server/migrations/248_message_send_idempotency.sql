-- Allow mobile/web clients to safely retry a message POST after an ambiguous network failure.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS client_message_id UUID;

CREATE UNIQUE INDEX IF NOT EXISTS messages_sender_client_message_id_uidx
  ON messages (match_id, sender_id, client_message_id)
  WHERE client_message_id IS NOT NULL;
