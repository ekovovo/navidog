import { mount } from "nsh";
import { Window } from "nsh/desktop";
import { AppShell } from "./src/features/shell/AppShell";

function Root() {
  return (
    <Window
      id="main"
      title="Navidog"
      titleBar={{ style: "hidden", height: 38 }}
      minSize={{ width: 920, height: 600 }}
    >
      <AppShell />
    </Window>
  );
}

mount(Root);
