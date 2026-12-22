-- Allow Shadowsocks 2022 inbounds alongside the existing protocols.
ALTER TABLE node_inbounds
    DROP CONSTRAINT IF EXISTS node_inbounds_protocol_check;

ALTER TABLE node_inbounds
    ADD CONSTRAINT node_inbounds_protocol_check
    CHECK (protocol IN ('vless_reality', 'hysteria2', 'tuic', 'anytls', 'shadowsocks'));
