import { ActionIcon, Alert, Button, Code, CopyButton, Group, Loader, Stack, Text, TextInput, Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useState, type FormEvent } from "react";
import type { ApiTokenDto, NewApiTokenDto } from "../../shared/docs";
import { api } from "../api";
import { CheckIcon, CopyIcon, TrashIcon } from "../icons";

const fail = (e: unknown) =>
  notifications.show({ color: "red", title: "That didn't work", message: e instanceof Error ? e.message : "Unknown error" });

function Snippet({ label, value }: { label: string; value: string }) {
  return (
    <Stack gap={4}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" fw={600}>
          {label}
        </Text>
        <CopyButton value={value}>
          {({ copied, copy }) => (
            <Tooltip label={copied ? "Copied" : "Copy"}>
              <ActionIcon variant="subtle" aria-label={`Copy: ${label}`} onClick={copy}>
                {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
              </ActionIcon>
            </Tooltip>
          )}
        </CopyButton>
      </Group>
      <Code block style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {value}
      </Code>
    </Stack>
  );
}

export function ApiTokens() {
  const [tokens, setTokens] = useState<ApiTokenDto[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<NewApiTokenDto | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const origin = window.location.origin;

  useEffect(() => {
    api.tokens().then(setTokens).catch(fail);
  }, []);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const token = await api.createToken(name.trim());
      setFresh(token);
      setTokens((t) => [token, ...(t ?? [])]);
      setName("");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (id: string) => {
    setBusy(true);
    try {
      setTokens(await api.revokeToken(id));
      if (fresh?.id === id) setFresh(null);
      setConfirm(null);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  const install = `mkdir -p ~/bin ~/.config/cdn-share && curl -fsSL ${origin}/cli/cdn-share -o ~/bin/cdn-share && chmod +x ~/bin/cdn-share && printf 'BASE_URL=%s\\nTOKEN=%s\\n' '${origin}' '${fresh?.token ?? "<token>"}' > ~/.config/cdn-share/env`;
  const skill = `mkdir -p ~/.claude/skills/cdn-share && curl -fsSL ${origin}/cli/SKILL.md -o ~/.claude/skills/cdn-share/SKILL.md`;

  return (
    <Stack className="sticker" p="lg" gap="md">
      <div>
        <Text fw={700}>API tokens</Text>
        <Text size="sm" c="dimmed">
          Tokens let the <code>cdn-share</code> CLI (and agents using it) publish doc shares as you. They can't touch images or users.
        </Text>
      </div>

      <form onSubmit={create}>
        <Group gap="xs" wrap="nowrap" align="flex-end">
          <TextInput
            label="New token"
            placeholder="laptop, claude, ci…"
            value={name}
            onChange={(e) => setName(e.currentTarget.value)}
            maxLength={60}
            style={{ flex: 1 }}
          />
          <Button type="submit" loading={busy} disabled={!name.trim()}>
            Create
          </Button>
        </Group>
      </form>

      {fresh && (
        <Alert color="teal" title={`Token "${fresh.name}" created`} withCloseButton onClose={() => setFresh(null)}>
          <Stack gap="sm">
            <Text size="sm">Copy it now; it won't be shown again.</Text>
            <Snippet label="Token" value={fresh.token} />
          </Stack>
        </Alert>
      )}

      <Snippet label="Install the CLI and save its config (needs ~/bin on your PATH)" value={install} />
      <Snippet label="Optional: teach Claude Code to use it" value={skill} />

      {tokens === null ? (
        <Loader size="sm" />
      ) : tokens.length === 0 ? (
        <Text size="sm" c="dimmed">
          No tokens yet.
        </Text>
      ) : (
        <Stack gap="xs">
          {tokens.map((t) => (
            <Group key={t.id} justify="space-between" wrap="nowrap">
              <div style={{ minWidth: 0 }}>
                <Text fw={600} size="sm" truncate>
                  {t.name} <Code>{t.prefix}…</Code>
                </Text>
                <Text size="xs" c="dimmed">
                  created {new Date(t.createdAt).toLocaleDateString()} ·{" "}
                  {t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleString()}` : "never used"}
                </Text>
              </div>
              <Button
                variant={confirm === t.id ? "filled" : "subtle"}
                color="red"
                size="xs"
                leftSection={<TrashIcon width={14} height={14} />}
                onClick={() => (confirm === t.id ? revoke(t.id) : setConfirm(t.id))}
                onBlur={() => setConfirm(null)}
                disabled={busy}
              >
                {confirm === t.id ? "Really revoke?" : "Revoke"}
              </Button>
            </Group>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
