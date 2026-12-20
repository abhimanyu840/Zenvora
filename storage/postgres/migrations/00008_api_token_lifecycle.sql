-- +goose Up
ALTER TABLE api_tokens
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS created_by UUID;

-- +goose StatementBegin
CREATE OR REPLACE FUNCTION resolve_api_token(p_token_hash TEXT)
RETURNS TABLE (tenant_id UUID, role_id UUID, expires_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT tenant_id, role_id, expires_at
    FROM api_tokens
    WHERE token_hash = p_token_hash
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
    LIMIT 1;
$$;
-- +goose StatementEnd

GRANT SELECT, INSERT, UPDATE, DELETE ON api_tokens TO zenvora_app;
GRANT EXECUTE ON FUNCTION resolve_api_token(TEXT) TO zenvora_app;

-- +goose Down
ALTER TABLE api_tokens
    DROP COLUMN IF EXISTS created_by,
    DROP COLUMN IF EXISTS last_used_at,
    DROP COLUMN IF EXISTS revoked_at;
