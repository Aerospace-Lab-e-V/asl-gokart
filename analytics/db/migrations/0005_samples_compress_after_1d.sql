-- 0002 compressed raw samples only after 7 days. With the kart online, ingest writes
-- ~1.1M rows/h, ~200 MB/h on disk (indexes are ~2/3 of that), so a week of
-- uncompressed chunks could fill the analytics VM's disk. One day is safe:
-- - The samples_1s refresh window (start_offset 1 day) still covers only
--   uncompressed chunks.
-- - A late backfill into a compressed chunk stays idempotent (see 0002).

SELECT remove_compression_policy('samples', if_exists => true);

SELECT add_compression_policy('samples', INTERVAL '1 day');
