import { forwardRef } from "react";
import {
  PagedTextEditor,
  type PagedTextEditorHandle,
} from "../../shared/ui/PagedTextEditor";

export type SqlQueryEditorHandle = PagedTextEditorHandle;
export const SqlQueryEditor = forwardRef<
  SqlQueryEditorHandle,
  { sql: string; onChange: (sql: string) => void }
>(function SqlQueryEditor({ sql, onChange }, ref) {
  return (
    <PagedTextEditor
      ref={ref}
      value={sql}
      onChange={onChange}
      label="SQL query"
      query
    />
  );
});
