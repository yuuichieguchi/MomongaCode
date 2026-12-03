export const LATEST_AGENT_WINDOW_SQL = `SELECT u.* FROM events u
     WHERE u.type = 'agent.state' AND json_extract(u.payload_json, '$.fact') = 'usage'
       AND (SELECT json_extract(s.payload_json, '$.profile') FROM events s
            WHERE s.session_id = u.session_id AND s.type = 'agent.session' AND s.id < u.id ORDER BY s.id DESC LIMIT 1) = :profile
     ORDER BY u.id DESC LIMIT 1`;
