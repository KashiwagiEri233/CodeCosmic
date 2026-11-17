import { useApp } from "../../store/app";
import { Explorer } from "./Explorer";
import { SearchPanel } from "./SearchPanel";

export function Sidebar() {
  const view = useApp((s) => s.sidebarView);
  return view === "search" ? <SearchPanel /> : <Explorer />;
}
