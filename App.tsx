import { mount, platform } from "nsh";
import { Window } from "nsh/desktop";
import { AppShell } from "./src/features/shell/AppShell";

function Root() {
  return (
    <Window
      id="main"
      title="Navidog"
      defaultSize={{ width: 1280, height: 800 }}
      titleBar={{
        style: "hidden",
        height: 44,
        ...(platform.os === "macos" ? { controlsOffset: { x: 16, y: 15 } } : {}),
      }}
      backdrop={platform.os === "macos" ? "sidebar" : "none"}
      minSize={{ width: 960, height: 620 }}
    >
      <AppShell />
    </Window>
  );
}

mount(Root);
