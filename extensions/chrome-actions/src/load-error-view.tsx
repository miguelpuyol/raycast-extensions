import { Action, ActionPanel, Icon, List } from "@raycast/api";

/** Empty view that explains why a list failed to load and offers a retry, instead of a misleading "No results". */
export function LoadErrorView({ title, error, onRetry }: { title: string; error: Error; onRetry: () => void }) {
  return (
    <List.EmptyView
      icon={Icon.ExclamationMark}
      title={title}
      description={error.message}
      actions={
        <ActionPanel>
          <Action title="Retry" icon={Icon.ArrowClockwise} onAction={onRetry} />
        </ActionPanel>
      }
    />
  );
}
