CHECK ((credit =
CASE upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+$'::text, ''::text, 'g'::text), '\s*[-–]\s*'::text, '-'::text, 'g'::text))
    WHEN 'A'::text THEN (0)::numeric
    WHEN 'T'::text THEN (0)::numeric
    WHEN 'H'::text THEN (0)::numeric
    WHEN 'NO-SHOW'::text THEN (0)::numeric
    WHEN 'H-P'::text THEN (1)::numeric
    WHEN 'P'::text THEN (1)::numeric
    WHEN 'WO'::text THEN (0)::numeric
    WHEN 'WO-P'::text THEN (0)::numeric
    WHEN 'H-HD'::text THEN 0.5
    WHEN 'HD'::text THEN 0.5
    ELSE ('-1'::integer)::numeric
END OR (superseded_at IS NOT NULL AND credit = 1 AND upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+
, '', 'g'), '\s*[-–]\s*', '-', 'g')) IN ('WO','WO-P'))))
