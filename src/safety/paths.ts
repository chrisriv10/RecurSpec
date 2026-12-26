import { lstat, readlink, realpath } from "node:fs/promises";
import path from "node:path";

export function isDangerousWorkspacePath(p: string): boolean {
  const normalized = p.replace(/\\/g, "/");
  if (normalized === "" || normalized === "." || normalized === "./") return false;
  if (normalized.startsWith("/")) return true;
  if (/^[A-Za-z]:(\/|$)/.test(normalized)) return true;
  if (normalized.startsWith("\\\\")) return true;
  const segments = normalized.split("/");
  let depth = 0;
  for (const seg of segments) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      depth -= 1;
      if (depth < 0) return true;
    } else {
      depth += 1;
    }
  }
  return false;
}

export function isPathInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  if (relative === "") return true;
  if (path.isAbsolute(relative)) return false;
  // A segment that begins with ".." means an actual parent step; a directory
  // literally named "..cache" (or ".cache") is not an escape attempt.
  return relative !== ".." && !relative.startsWith(".." + path.sep);
}

export function resolveInWorkspace(workspaceDir: string, target: string): string {
  const resolved = path.resolve(workspaceDir, target);
  if (!isPathInside(workspaceDir, resolved)) {
    throw new Error("Refusing to touch path outside the workspace: " + target);
  }
  return resolved;
}

const MAX_SYMLINK_DEPTH = 16;

// Centralized symlink-aware workspace containment check. Verifies lexical
// containment first, then walks to the nearest existing ancestor (handling
// dangling symlinks as well) and ensures the real destination stays inside
// realpath(workspaceDir).
export async function resolveInWorkspaceReal(
  workspaceDir: string,
  target: string,
  depth = 0
): Promise<string> {
  if (depth > MAX_SYMLINK_DEPTH) {
    throw new Error("Refusing to follow path with too many symlink levels: " + target);
  }
  const resolved = resolveInWorkspace(workspaceDir, target);
  const realRoot = await realpath(workspaceDir);

  let current = resolved;
  const suffix: string[] = [];
  for (;;) {
    try {
      const lst = await lstat(current);
      if (lst.isSymbolicLink()) {
        try {
          const realTarget = await realpath(current);
          if (!isPathInside(realRoot, realTarget)) {
            throw new Error("Refusing to touch path outside the workspace: " + target);
          }
          if (suffix.length > 0) {
            await resolveInWorkspaceReal(realRoot, path.join(realTarget, ...suffix), depth + 1);
          }
          return resolved;
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
          // Dangling symlink: inspect its target explicitly instead of stepping
          // up to the symlink's parent directory.
          const linkTarget = await readlink(current);
          const nextPath = path.resolve(path.dirname(current), linkTarget, ...suffix);
          if (!isPathInside(workspaceDir, nextPath) && !isPathInside(realRoot, nextPath)) {
            throw new Error("Refusing to touch path outside the workspace: " + target);
          }
          await resolveInWorkspaceReal(realRoot, nextPath, depth + 1);
          return resolved;
        }
      }
      const realCurrent = await realpath(current);
      if (!isPathInside(realRoot, realCurrent)) {
        throw new Error("Refusing to touch path outside the workspace: " + target);
      }
      return resolved;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw err;
      const parent = path.dirname(current);
      if (parent === current) {
        throw new Error("Refusing to touch path outside the workspace: " + target);
      }
      suffix.unshift(path.basename(current));
      current = parent;
    }
  }
}

