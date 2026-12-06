import { useEffect, useState } from "react";
import { Library } from "./pages/Library";
import { Recorder } from "./pages/Recorder";
import { Editor } from "./pages/Editor";
import { useEvents } from "./api";
import { Toaster } from "./components/Toaster";

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

export const navigate = (h: string) => {
  location.hash = h;
};

export function App() {
  const hash = useHash();

  // Claude can ask for an export over MCP; route it to the right editor.
  useEvents((ev) => {
    // Never navigate away from the recorder: that would throw away a recording in progress.
    if (ev.type === "export-request" && !location.hash.startsWith("#/record")) {
      sessionStorage.setItem("pendingExport", JSON.stringify(ev));
      if (!location.hash.startsWith(`#/edit/${ev.projectId}`)) navigate(`#/edit/${ev.projectId}`);
      else window.dispatchEvent(new CustomEvent("pending-export"));
    }
  });

  const [path] = hash.slice(1).split("?");
  const parts = path.split("/").filter(Boolean);
  const page = parts[0] === "record" ? <Recorder /> : parts[0] === "edit" && parts[1] ? <Editor key={parts[1]} id={parts[1]} /> : <Library />;
  return (
    <>
      <div className="route" key={parts[0] === "edit" ? `edit/${parts[1]}` : parts[0] ?? "home"}>
        {page}
      </div>
      <Toaster />
    </>
  );
}
