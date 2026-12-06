import { z } from 'zod';

// The main process validates every input from the renderer with these schemas
// before touching the file system. The renderer is sandboxed, but its input is
// still treated as untrusted.

const path = z.string().min(1);

/** A single file or folder name, without path separators. */
const itemName = z
  .string()
  .trim()
  .min(1)
  .max(255)
  .refine((name) => !/[/\\]/.test(name) && name !== '.' && name !== '..', {
    error: 'A name cannot contain path separators or be "." or "..".',
  });

export const ipcInput = {
  path,
  paths: z.array(path).min(1),
  rename: z.tuple([path, itemName]),
  createFolder: z.tuple([path, itemName]),
  transfer: z.object({ sources: z.array(path).min(1), destinationFolder: path }),
  textFile: z.object({ path, text: z.string(), modifiedAt: z.iso.datetime() }),
  jobId: z.string().min(1),
  conversationId: z.string().min(1),
  ask: z.object({
    conversationId: z.string().min(1).optional(),
    rootPath: path,
    attachedPaths: z.array(path),
    question: z.string().trim().min(1).max(2000),
  }),
};
