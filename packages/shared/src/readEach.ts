import { z } from 'zod';

/** Reads each item alone with `schema`: one it cannot read is left out, the others kept. */
export function readEach<T>(schema: z.ZodType<T>) {
  return z.array(z.unknown()).transform((items) =>
    items.flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}
