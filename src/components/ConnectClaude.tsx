import { useEffect, useState } from "react";
import { api } from "../api";

function Copy({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="copy">
      <pre>{text}</pre>
      <button
        className="small"
        onClick={() => {
          navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1200);
        }}
      >
        {done ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function ConnectClaude({ compact }: { compact?: boolean }) {
  const [info, setInfo] = useState<{ mcpUrl: string; cwd: string; stdioScript: string } | null>(null);
  useEffect(() => {
    api.info().then(setInfo).catch(() => {});
  }, []);
  if (!info) return null;
  const desktop = JSON.stringify(
    { mcpServers: { "demo-studio": { command: "npx", args: ["-y", "tsx", info.stdioScript] } } },
    null,
    2,
  );
  return (
    <section className="connect">
      <h3>
        <span className="claude-mark">✳</span> Edit with Claude
      </h3>
      {!compact && <p className="muted small">Connect Claude over MCP. It can watch your recording, add cinematic zooms, cut dead air, add titles and export — and every change shows up here live.</p>}
      <p className="small">
        <b>Claude Code</b> (run once):
      </p>
      <Copy text={`claude mcp add --transport http demo-studio ${info.mcpUrl}`} />
      <p className="small">
        <b>Claude Desktop</b> — add to <code>claude_desktop_config.json</code>:
      </p>
      <Copy text={desktop} />
      {!compact && (
        <>
          <p className="small">Then try:</p>
          <ul className="small prompts">
            <li>“Look at my latest Demo Studio recording and add smooth zooms on every important click.”</li>
            <li>“Cut all silences longer than a second and add a title card.”</li>
            <li>“Make it vertical for social, camera full screen for the first 3 seconds, then export.”</li>
          </ul>
        </>
      )}
    </section>
  );
}
