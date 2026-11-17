import { Clock, FolderOpen, Loader2, MessagesSquare, MousePointerClick, Network } from "lucide-react";
import { useApp } from "../../store/app";
import { Logo } from "../common/Logo";

function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(iso).toLocaleDateString("zh-CN");
}

export function Welcome() {
  const recent = useApp((s) => s.recent);
  const opening = useApp((s) => s.openingWorkspace);
  const openFolderDialog = useApp((s) => s.openFolderDialog);
  const openWorkspace = useApp((s) => s.openWorkspace);

  return (
    <div className="welcome">
      <div className="welcome-inner">
        <section className="welcome-hero">
          <div className="welcome-logo">
            <Logo size={52} />
          </div>
          <h1>CodeCosmic</h1>
          <p className="welcome-tagline">从架构出发，快速读懂每一个项目。</p>
          <div className="welcome-actions">
            <button type="button" className="button is-primary is-large" onClick={() => void openFolderDialog()} disabled={opening}>
              {opening ? <Loader2 size={18} className="spin" /> : <FolderOpen size={18} />}
              {opening ? "正在打开…" : "打开文件夹"}
            </button>
            <span className="welcome-hint">
              <kbd>Ctrl</kbd> + <kbd>O</kbd>
            </span>
          </div>

          <div className="welcome-recent">
            <h2>
              <Clock size={14} /> 最近打开
            </h2>
            {recent.length === 0 ? (
              <p className="welcome-empty">还没有打开过项目。选择一个本地代码文件夹开始吧。</p>
            ) : (
              <ul>
                {recent.slice(0, 6).map((r) => (
                  <li key={r.workspaceId}>
                    <button type="button" className="recent-item" onClick={() => void openWorkspace(r.rootPath)} disabled={opening}>
                      <span className="recent-name">{r.name}</span>
                      <span className="recent-path" title={r.rootPath}>
                        {r.rootPath}
                      </span>
                      <span className="recent-time">{timeAgo(r.lastOpenedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="welcome-features" aria-label="主要功能">
          <article className="feature-card">
            <div className="feature-icon is-blue">
              <Network size={20} />
            </div>
            <div>
              <h3>架构总览</h3>
              <p>打开项目后自动展示模块与依赖关系，一眼看清项目全貌。</p>
            </div>
          </article>
          <article className="feature-card">
            <div className="feature-icon is-violet">
              <MousePointerClick size={20} />
            </div>
            <div>
              <h3>图码联动</h3>
              <p>单击模块查看职责与相关文件，双击直接打开源码并定位到对应位置。</p>
            </div>
          </article>
          <article className="feature-card">
            <div className="feature-icon is-teal">
              <MessagesSquare size={20} />
            </div>
            <div>
              <h3>Agent 深度探索</h3>
              <p>用自然语言提问，回答附带源码出处，点击即可跳转到对应代码行。</p>
            </div>
          </article>
        </section>
      </div>
    </div>
  );
}
