-- Normalize node region into ISO 3166-1 alpha-2 country/region code and add concrete location description.

ALTER TABLE nodes
    ADD COLUMN IF NOT EXISTS location TEXT NOT NULL DEFAULT '';

-- Preserve non-2-letter legacy region labels into `location` when `location` is empty,
-- and normalize valid 2-letter codes to uppercase.
UPDATE nodes
SET location = CASE
        WHEN location <> '' THEN location
        WHEN region ~ '^[A-Za-z]{2}$' THEN ''
        WHEN LOWER(TRIM(region)) = 'default' OR TRIM(region) = '' THEN ''
        ELSE TRIM(region)
    END,
    region = CASE
        WHEN TRIM(region) ~ '^[A-Za-z]{2}$' THEN UPPER(TRIM(region))
        ELSE 'XX'
    END;
