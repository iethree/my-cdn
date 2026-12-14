import { ActionIcon, Anchor, Button, Center, CopyButton, FileButton, Group, Loader, Stack, Text, Title, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate } from "react-router";
import type { DocDto } from "../../shared/docs";
import { api, formatBytes, uploadDoc } from "../api";
import { authClient } from "../auth";
import { DeletePopover } from "../components/DeletePopover";
import { SessionActions } from "../components/SessionActions";
import { Shell } from "../components/Shell";
import { CheckIcon, CopyIcon, ExternalIcon, UploadIcon } from "../icons";

const fail = (e: unknown) =>
  notifications.show({ color: "red", title: "That didn't work", message: e instanceof Error ? e.message : "Unknown error" });

// Folder picks report "folder/sub/file"; the share should contain "sub/file". Dotfiles are skipped, as in the CLI.
function folderFiles(files: File[]) {
  return files
    .map((file) => ({ file, path: (file.webkitRelativePath || file.name).split("/").slice(1).join("/") }))
    .filter(({ path }) => path && !path.split("/").some((s) => s.startsWith(".")));
}

export function Docs() {
  const { data: session, isPending } = authClient.useSession();
  const [docs, setDocs] = useState<DocDto[] | null>(null);
  const [busy, setBusy] = useState(false);
  const folderInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (session) api.docs().then(setDocs).catch(fail);
  }, [session]);

  if (isPending) {
    return (
      <Shell>
        <Center py="xl">
          <Loader />
        </Center>
      </Shell>
    );
  }
  if (!session) return <Navigate to="/" replace />;

  const publish = async (files: { file: File; path: string }[]) => {
    if (!files.length) return;
    setBusy(true);
    try {
      const doc = await uploadDoc(files);
      setDocs((d) => [doc, ...(d ?? [])]);
      await navigator.clipboard.writeText(doc.url).catch(() => {});
      notifications.show({ color: "teal", title: `Published ${doc.title}`, message: "Link copied to the clipboard." });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (slug: string) => {
    try {
      await api.removeDoc(slug);
      setDocs((d) => d?.filter((x) => x.slug !== slug) ?? null);
    } catch (e) {
      fail(e);
    }
  };

  return (
    <Shell title="Docs" right={<SessionActions email={session.user.email} />}>
      <Stack gap="xl" maw={820} mx="auto">
        <Group justify="space-between" align="flex-end">
          <div>
            <Title order={2}>Doc shares</Title>
            <Text c="dimmed" size="sm">
              HTML pages and Markdown at <code>/d/…</code>. Anyone with a link can view it; only you can see this list.
              Publish from a terminal or an agent with the <Anchor component={Link} to="/settings">cdn-share CLI</Anchor>.
            </Text>
          </div>
          <Group gap="xs">
            <FileButton multiple onChange={(files) => publish(files.map((file) => ({ file, path: file.name })))}>
              {(props) => (
                <Button {...props} loading={busy} leftSection={<UploadIcon width={14} height={14} />}>
                  Files
                </Button>
              )}
            </FileButton>
            <Button variant="default" disabled={busy} leftSection={<UploadIcon width={14} height={14} />} onClick={() => folderInput.current?.click()}>
              Folder
            </Button>
            <input
              ref={(el) => {
                folderInput.current = el;
                el?.setAttribute("webkitdirectory", "");
              }}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.currentTarget.files ?? [])];
                e.currentTarget.value = "";
                publish(folderFiles(files));
              }}
            />
          </Group>
        </Group>

        {docs === null ? (
          <Loader />
        ) : docs.length === 0 ? (
          <Text c="dimmed">No shares yet.</Text>
        ) : (
          <Stack gap="sm">
            {docs.map((d) => (
              <Group key={d.slug} className="sticker" p="sm" justify="space-between" wrap="nowrap">
                <div style={{ minWidth: 0 }}>
                  <Anchor href={d.url} target="_blank" rel="noreferrer" fw={700} c="inherit" style={{ display: "block" }} truncate>
                    {d.title}
                  </Anchor>
                  <Text size="xs" c="dimmed" truncate>
                    /d/{d.slug}/ · {d.fileCount} file{d.fileCount === 1 ? "" : "s"} · {formatBytes(d.size)} · updated{" "}
                    {new Date(d.updatedAt).toLocaleString()}
                  </Text>
                </div>
                <Group gap={6} wrap="nowrap">
                  <CopyButton value={d.url}>
                    {({ copied, copy }) => (
                      <Tooltip label={copied ? "Copied" : "Copy link"}>
                        <ActionIcon variant="default" radius="xl" aria-label="Copy link" onClick={copy}>
                          {copied ? <CheckIcon width={15} height={15} /> : <CopyIcon width={15} height={15} />}
                        </ActionIcon>
                      </Tooltip>
                    )}
                  </CopyButton>
                  <Tooltip label="Open">
                    <ActionIcon component="a" href={d.url} target="_blank" rel="noreferrer" variant="default" radius="xl" aria-label="Open">
                      <ExternalIcon width={15} height={15} />
                    </ActionIcon>
                  </Tooltip>
                  <DeletePopover name={d.title} kind="share" onConfirm={() => remove(d.slug)} />
                </Group>
              </Group>
            ))}
          </Stack>
        )}
      </Stack>
    </Shell>
  );
}
