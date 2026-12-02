CHECK (
 credit = CASE upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+$', '', 'g'), '\s*[-–]\s*', '-', 'g'))
 WHEN 'A' THEN 0 WHEN 'T' THEN 0 WHEN 'H' THEN 0 WHEN 'NO-SHOW' THEN 0
 WHEN 'P' THEN 1 WHEN 'H-P' THEN 1 WHEN 'WO' THEN 0 WHEN 'WO-P' THEN 0
 WHEN 'HD' THEN 0.5 WHEN 'H-HD' THEN 0.5 ELSE -1 END
 OR (superseded_at IS NOT NULL AND credit = 1
 AND upper(regexp_replace(regexp_replace(original_status, '^\s+|\s+$', '', 'g'), '\s*[-–]\s*', '-', 'g')) IN ('WO','WO-P'))
)
