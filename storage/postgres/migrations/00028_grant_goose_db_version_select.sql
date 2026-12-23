-- +goose Up
-- [HUMAN REVIEW] Grant least-privilege SELECT on Goose version table to zenvora_app
-- so API (api/app/schema_compat.py) and Gateway (checkPostgresSchemaVersion) can verify
-- schema compatibility at startup without SQLSTATE 42501 (InsufficientPrivilege).
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenvora_app')
       AND to_regclass('public.goose_db_version') IS NOT NULL THEN
        EXECUTE 'GRANT SELECT ON TABLE public.goose_db_version TO zenvora_app';
    END IF;
END $$;
-- +goose StatementEnd

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'zenvora_app')
       AND to_regclass('public.goose_db_version') IS NOT NULL THEN
        EXECUTE 'REVOKE SELECT ON TABLE public.goose_db_version FROM zenvora_app';
    END IF;
END $$;
-- +goose StatementEnd
