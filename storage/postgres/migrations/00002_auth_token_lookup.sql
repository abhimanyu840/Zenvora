-- +goose Up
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
      AND (expires_at IS NULL OR expires_at > now())
    LIMIT 1;
$$;
-- +goose StatementEnd

GRANT EXECUTE ON FUNCTION resolve_api_token(TEXT) TO zenvora_app;

-- +goose Down
DROP FUNCTION IF EXISTS resolve_api_token(TEXT);
