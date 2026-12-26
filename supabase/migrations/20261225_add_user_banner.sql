-- Migración para soporte de banner de perfil de usuario en GLauncher
-- En MariaDB también se puede usar LONGTEXT si se guardan data URIs.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_url TEXT;
