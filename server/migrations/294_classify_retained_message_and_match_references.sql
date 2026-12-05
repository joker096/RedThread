-- Account deletion redacts authored message bodies and closes matches, but
-- the retained relationship history still contains direct account UUIDs.
-- Classify these references honestly; do not erase safety/relationship history
-- or claim anonymization without an approved retention and replacement model.

COMMENT ON COLUMN public.messages.sender_id IS
  'Direct Vow users.id UUID identifying the message author. Account deletion replaces the authored body with a deletion marker but retains this sender reference and relationship linkage; the row remains linkable personal data, not an anonymous message.';

COMMENT ON COLUMN public.messages.match_id IS
  'Vow match UUID linking the retained message row to both relationship participants. It remains a relationship locator after the match is closed and is not an anonymous resource reference.';

COMMENT ON COLUMN public.matches.user_a_id IS
  'Direct Vow users.id UUID for one participant in the relationship. Closing a match does not remove or pseudonymize this subject reference.';

COMMENT ON COLUMN public.matches.user_b_id IS
  'Direct Vow users.id UUID for the other participant in the relationship. Closing a match does not remove or pseudonymize this subject reference.';
