ALTER TABLE product_events ADD COLUMN tunnel_530_recovery_ms INTEGER
  CHECK (tunnel_530_recovery_ms IS NULL OR (
    tunnel_530_recovery_ms IN (0, 5000, 15000, 30000, 60000, 300000)
    AND event IN ('connection.connect', 'connection.reconnect')
    AND outcome = 'succeeded' AND mode IS 'remote'
    AND surface IN ('ios', 'ipados') AND platform = surface
  ));
