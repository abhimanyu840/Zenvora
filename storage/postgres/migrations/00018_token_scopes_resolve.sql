-- +goose Up
-- [HUMAN REVIEW] Additive token resolver returning scopes JSONB while keeping
-- resolve_api_token(TEXT) unchanged for backwards compatibility.
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION resolve_api_token_v2(p_token_hash TEXT)
RETURNS TABLE (tenant_id UUID, role_id UUID, expires_at TIMESTAMPTZ, scopes JSONB)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT tenant_id, role_id, expires_at, scopes
    FROM api_tokens
    WHERE token_hash = p_token_hash
      AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > now())
    LIMIT 1;
$$;
-- +goose StatementEnd

GRANT EXECUTE ON FUNCTION resolve_api_token_v2(TEXT) TO zenvora_app;

-- +goose Down
DROP FUNCTION IF EXISTS resolve_api_token_v2(TEXT);
