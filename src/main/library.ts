// 作品库：扫描 projects 目录，汇总每条生成记录
import { app } from 'electron';
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectInfo } from '../shared/types';

interface ProjectMeta {
  topic?: string; templateId?: string; duration?: number; createdAt?: string;
}

export function projectsRoot(): string {
  return join(app.getPath('userData'), 'projects');
}

export function listProjects(): ProjectInfo[] {
  const root = projectsRoot();
  let dirs: string[] = [];
  try { dirs = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); }
  catch { return []; }

  const out: ProjectInfo[] = [];
  for (const name of dirs) {
    const dir = join(root, name);
    try {
      const finalPath = join(dir, 'final.mp4');
      const hasFinal = existsSync(finalPath);
      // 封面：封面工坊产物 cover.png 优先（带压字标题），旧项目兜底分镜首图 S001.png
      const coverCand = join(dir, 'cover.png');
      const s001 = join(dir, 'S001.png');
      const coverPath = existsSync(coverCand) ? coverCand : existsSync(s001) ? s001 : '';

      let meta: ProjectMeta = {};
      const metaPath = join(dir, 'project.json');
      if (existsSync(metaPath)) {
        try { meta = JSON.parse(readFileSync(metaPath, 'utf8')) as ProjectMeta; } catch { /* 旧项目无元数据 */ }
      }

      // 时长优先取元数据；旧项目从 storyboard.json 末镜 end 推
      let duration = meta.duration ?? 0;
      if (!duration && existsSync(join(dir, 'storyboard.json'))) {
        try {
          const sb = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8')) as { shots?: { end: number }[] };
          duration = sb.shots?.length ? sb.shots[sb.shots.length - 1].end : 0;
        } catch { /* ignore */ }
      }

      // 已生成发布文案的平台数（publish.json 条目数；无文件为 0）
      let publishCount = 0;
      const pubPath = join(dir, 'publish.json');
      if (existsSync(pubPath)) {
        try { publishCount = Object.keys(JSON.parse(readFileSync(pubPath, 'utf8')) as Record<string, unknown>).length; }
        catch { /* 损坏的 publish.json 不影响列表 */ }
      }

      // 文件夹名格式：YYYY-MM-DD-HH-mm-<slug>
      const m = name.match(/^(\d{4}-\d{2}-\d{2}-\d{2}-\d{2})-(.*)$/);
      const createdAt = meta.createdAt ?? (m ? m[1].replace(/-(\d{2})$/, ':$1') : name);
      const slug = m ? m[2] : name;
      out.push({
        dir, name, createdAt,
        topic: meta.topic ?? slug,
        templateId: meta.templateId ?? '',
        duration: Math.round(duration * 10) / 10,
        hasFinal, coverPath, finalPath: hasFinal ? finalPath : '',
        publishCount,
      });
    } catch { /* 单个项目损坏不影响列表 */ }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
