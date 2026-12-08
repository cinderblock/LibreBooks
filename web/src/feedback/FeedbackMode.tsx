// Feedback mode (plans/feedback.md): the header's Feedback button turns the
// pointer into a picker; clicking anything (or "The whole page") opens a
// dialog to say what you think, with a screenshot you can leave out. Offered
// only when the server collects feedback (`session.feedback`).
//
// While picking, the page's own clicks, presses and keys are held back (so
// pointing at Save doesn't save) except on the feedback UI itself. Keyboard:
// Tab to an element and press Enter to pick it; Esc cancels.

import { ActionIcon, Button, Checkbox, Group, Image, Modal, Paper, Stack, Text, Textarea } from '@mantine/core';
import { useComputedColorScheme } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconMessageReport } from '@tabler/icons-react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useApi, useCompanyId } from '~/api/context';
import { describeError } from '~/api/errors';
import { useSession } from '~/api/hooks';
import { sk } from '~/api/keys';
import type { FeedbackContext, NewFeedback } from '~/api/types';
import { useDesktopView } from '~/lib/prefs';
import { useIsMobile } from '~/lib/useMobile';
import { windowTitle } from '~/windows/catalog';
import { useOpenWindow, useWindowsSelector } from '~/windows/WindowsProvider';
import { paths } from '~/windows/paths';
import { type Screenshot, captureScreen } from './capture';
import { FEEDBACK_UI_ATTR, describeTarget, pickTarget, windowOf } from './describe';

// ---- picking on or off, shared by the button and the layer ----------------------

let picking = false;
const listeners = new Set<() => void>();
function setPicking(on: boolean) {
  if (picking === on) return;
  picking = on;
  if (on) document.documentElement.setAttribute('data-feedback-picking', '');
  else document.documentElement.removeAttribute('data-feedback-picking');
  for (const l of listeners) l();
}
function usePicking(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => picking,
  );
}

const ui = { [FEEDBACK_UI_ATTR]: '' };

/** Whether this server collects feedback. */
export function useFeedbackOn(): boolean {
  return useSession().data?.feedback === true;
}

/** The header's button: Feedback mode on and off. */
export function FeedbackButton({ compact = false }: { compact?: boolean }) {
  const on = useFeedbackOn();
  const active = usePicking();
  if (!on) return null;
  const label = active ? 'Stop giving feedback' : 'Give feedback: point at what it’s about';
  return compact ? (
    <ActionIcon {...ui} variant={active ? 'filled' : 'subtle'} color="orange" size="xl" aria-label={label} aria-pressed={active} onClick={() => setPicking(!active)} data-testid="feedback-button">
      <IconMessageReport size={22} />
    </ActionIcon>
  ) : (
    <Button
      {...ui}
      size="compact-xs"
      variant={active ? 'filled' : 'subtle'}
      color="orange"
      leftSection={<IconMessageReport size={14} />}
      aria-label={label}
      aria-pressed={active}
      onClick={() => setPicking(!active)}
      data-testid="feedback-button"
      style={{ flexShrink: 0 }}
    >
      Feedback
    </Button>
  );
}

// ---- the layer: picker while picking, then the dialog ----------------------------

interface Chosen {
  context: FeedbackContext;
  screenshot: Screenshot | null;
  /** How the dialog names what was picked. */
  about: string;
}

declare const __LIBREBOOKS_VERSION__: string;
const UI_VERSION = typeof __LIBREBOOKS_VERSION__ === 'string' ? __LIBREBOOKS_VERSION__ : 'dev';

/** Everything Feedback mode draws. Once per company shell. */
export function FeedbackLayer() {
  const on = useFeedbackOn();
  const active = usePicking();
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [capturing, setCapturing] = useState(false);
  const mobile = useIsMobile();
  const [view] = useDesktopView();
  const theme = useComputedColorScheme('light');
  // Window titles, read when something is picked (not a reason to redraw).
  const titles = useWindowsSelector((s) => ({ windows: s.windows, titles: s.titles }));
  const titlesRef = useRef(titles);
  titlesRef.current = titles;

  // Turning feedback off on the server, or leaving the company, ends picking.
  useEffect(() => () => setPicking(false), []);
  useEffect(() => {
    if (!on) setPicking(false);
  }, [on]);

  const pick = async (el: Element | null) => {
    setPicking(false);
    const target = el ? describeTarget(el) : undefined;
    const windowKey = el ? windowOf(el)?.getAttribute('data-window') : null;
    const { windows, titles: t } = titlesRef.current;
    const desc = windowKey ? windows.find((w) => w.key === windowKey) : undefined;
    const windowName = desc ? windowTitle(desc, t) : undefined;
    const context: FeedbackContext = {
      route: `${location.pathname}${location.search}`,
      window: windowName,
      target,
      viewport: { width: innerWidth, height: innerHeight, scale: devicePixelRatio || 1 },
      shell: mobile ? 'mobile' : 'desktop',
      layout: mobile ? undefined : view === 'one' ? 'one_window' : 'multiple_windows',
      theme,
      user_agent: navigator.userAgent,
      ui_version: UI_VERSION,
    };
    const what = target ? (target.name ?? target.text ?? target.role ?? target.tag) : null;
    const about = what ? `“${what}”${windowName ? ` in ${windowName}` : ''}` : windowName ? `the ${windowName} window` : 'this page';
    // Let the picker's outline and banner go before drawing the screen.
    setCapturing(true);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const screenshot = await captureScreen(el ? el.getBoundingClientRect() : null);
    setCapturing(false);
    setChosen({ context, screenshot, about });
  };

  if (!on) return null;
  return (
    <>
      {active && <Picker onPick={(el) => void pick(el)} />}
      {capturing && (
        <Paper {...ui} className="lb-feedback-banner" shadow="md" p="xs" role="status">
          <Text size="sm">Taking a screenshot…</Text>
        </Paper>
      )}
      {chosen && <SendFeedback chosen={chosen} onClose={() => setChosen(null)} />}
    </>
  );
}

function Picker({ onPick }: { onPick(el: Element | null): void }) {
  const mobile = useIsMobile();
  const [hover, setHover] = useState<{ rect: DOMRect; label: string } | null>(null);
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;

  useEffect(() => {
    const inUi = (e: Event) => e.target instanceof Element && !!e.target.closest(`[${FEEDBACK_UI_ATTR}]`);
    const show = (el: Element | null) => {
      const t = pickTarget(el);
      if (!t) return setHover(null);
      const d = describeTarget(t);
      setHover({ rect: t.getBoundingClientRect(), label: d.name ?? d.role ?? d.tag });
    };
    const move = (e: PointerEvent) => {
      if (inUi(e)) return setHover(null);
      show(document.elementFromPoint(e.clientX, e.clientY));
    };
    const block = (e: Event) => {
      if (inUi(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const click = (e: MouseEvent) => {
      if (inUi(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const t = pickTarget(document.elementFromPoint(e.clientX, e.clientY));
      if (t) onPickRef.current(t);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPicking(false);
      } else if (e.key === 'Enter' && !inUi(e)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const t = pickTarget(document.activeElement);
        if (t) onPickRef.current(t);
      }
    };
    const focus = (e: FocusEvent) => {
      if (!inUi(e)) show(e.target as Element);
    };
    const blocked = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'dblclick', 'auxclick', 'contextmenu', 'submit'] as const;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('focusin', focus, true);
    for (const t of blocked) window.addEventListener(t, block, true);
    return () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('focusin', focus, true);
      for (const t of blocked) window.removeEventListener(t, block, true);
    };
  }, []);

  return (
    <>
      {hover && (
        <div
          {...ui}
          className="lb-feedback-outline"
          style={{ left: hover.rect.x - 3, top: hover.rect.y - 3, width: hover.rect.width + 6, height: hover.rect.height + 6 }}
          aria-hidden
        >
          <span className="lb-feedback-outline-label">{hover.label}</span>
        </div>
      )}
      <Paper {...ui} className="lb-feedback-banner" shadow="md" p="xs" role="region" aria-label="Feedback mode" data-testid="feedback-banner">
        <Group gap="xs" wrap="wrap" justify="center">
          <Text size="sm">{mobile ? 'Tap what your feedback is about.' : 'Click what your feedback is about. Esc to cancel.'}</Text>
          <Button size="compact-sm" variant="light" onClick={() => onPick(null)}>
            The whole page
          </Button>
          <Button size="compact-sm" variant="subtle" color="gray" onClick={() => setPicking(false)}>
            Cancel
          </Button>
        </Group>
      </Paper>
    </>
  );
}

function SendFeedback({ chosen, onClose }: { chosen: Chosen; onClose(): void }) {
  const api = useApi();
  const co = useCompanyId();
  const qc = useQueryClient();
  const open = useOpenWindow();
  const [comment, setComment] = useState('');
  const [withShot, setWithShot] = useState(true);
  const send = useMutation({
    mutationFn: () => {
      const body: NewFeedback = {
        comment,
        company_id: co,
        context: chosen.context,
        screenshot_png: withShot && chosen.screenshot ? chosen.screenshot.base64 : undefined,
      };
      return api.submitFeedback(body);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: sk.myFeedback });
      notifications.show({
        color: 'teal',
        message: (
          <span>
            Thanks: your feedback was sent.{' '}
            <Button variant="transparent" size="compact-xs" p={0} onClick={() => open(paths.feedback())}>
              See My Feedback
            </Button>
          </span>
        ),
      });
      onClose();
    },
  });
  return (
    <Modal {...ui} opened onClose={onClose} title="Send feedback" size="lg" data-testid="feedback-dialog">
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          About {chosen.about}
        </Text>
        <Textarea
          label="What do you think?"
          description="What’s wrong, confusing, or missing? What did you expect to happen?"
          autosize
          minRows={4}
          maxRows={12}
          maxLength={10_000}
          value={comment}
          onChange={(e) => setComment(e.currentTarget.value)}
          data-autofocus
          required
        />
        {chosen.screenshot ? (
          <Stack gap={6}>
            <Checkbox
              checked={withShot}
              onChange={(e) => setWithShot(e.currentTarget.checked)}
              label="Include this screenshot"
              description="It shows what was on your screen, figures and names included."
            />
            {withShot && <Image src={chosen.screenshot.dataUrl} alt="The screenshot that will be sent" radius="sm" mah={260} fit="contain" style={{ border: '1px solid var(--mantine-color-default-border)' }} />}
          </Stack>
        ) : (
          <Text size="xs" c="dimmed">
            No screenshot: this browser couldn’t draw one.
          </Text>
        )}
        {send.error && (
          <Text size="sm" c="red" role="alert">
            {describeError(send.error)}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button color="orange" disabled={!comment.trim()} loading={send.isPending} onClick={() => send.mutate()}>
            Send
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
