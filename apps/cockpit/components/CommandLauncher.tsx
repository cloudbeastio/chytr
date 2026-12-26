"use client";

/**
 * Swipe deck — command launcher chips (P4, wave 3). Design doc §6.2: "the surface
 * leads with the ~10 most-used commands as tappable chips, grouped by work type,
 * plus a 'More' affordance to the full menu." Reads the curated
 * `lib/deckCommands.json` registry — NOT a runtime parse of `(internal agent config)`
 * (this Next app has no filesystem access to that tree at request time; see the
 * design doc's "Decision — curated in-repo JSON registry").
 *
 * v1 scope cut: every chip is `seed_chat` only — tapping it seeds the graph
 * chat's input with the command's `seed_prompt` and auto-sends (a status/
 * what's-due question about that workflow). It never dispatches an agent run —
 * that's `entry_mode: dispatch_agent`, explicitly deferred (design doc §10-Q9:
 * "should launching a command from the deck be able to kick any agent run... or
 * only a safelist... deferring outward-acting ones until the question-card
 * round-trip is proven"). The orchestrator wires the eventual dispatch path.
 *
 * Ordering: v1 renders the registry's first ~10 entries flat as the default
 * view (no `launcher_tap`-frequency ranking yet — that's the dogfooded
 * personalization the design doc describes once events accrue; see the report's
 * Integration TODOs). "More" expands the full list grouped by `group`.
 */

import { useState } from "react";
import deckCommandsData from "@/lib/deckCommands.json";

export type DeckCommand = {
  slug: string;
  label: string;
  group: string;
  description: string;
  seed_prompt: string;
};

const ALL_COMMANDS: DeckCommand[] = (deckCommandsData as { commands: DeckCommand[] })
  .commands;
const TOP_COUNT = 10;

export type CommandLauncherProps = {
  /** Called when the operator taps a chip — the parent (DeckChat) owns logging the
   * `launcher_tap` deck_event and seeding + auto-sending the chat input. */
  onPick: (command: DeckCommand) => void;
  disabled?: boolean;
};

function groupCommands(commands: DeckCommand[]): [string, DeckCommand[]][] {
  const order: string[] = [];
  const byGroup = new Map<string, DeckCommand[]>();
  for (const cmd of commands) {
    if (!byGroup.has(cmd.group)) {
      byGroup.set(cmd.group, []);
      order.push(cmd.group);
    }
    byGroup.get(cmd.group)!.push(cmd);
  }
  return order.map((g) => [g, byGroup.get(g)!]);
}

export default function CommandLauncher({ onPick, disabled }: CommandLauncherProps) {
  const [expanded, setExpanded] = useState(false);
  const top = ALL_COMMANDS.slice(0, TOP_COUNT);
  const grouped = groupCommands(ALL_COMMANDS);

  return (
    <div className="cmd-launcher">
      <style>{COMMAND_LAUNCHER_STYLE}</style>
      <p className="task-desc" style={{ marginTop: 0 }}>
        Ask the graph anything, or start with a status check on one of these —
        read-only, nothing is dispatched from here yet.
      </p>

      {!expanded ? (
        <div className="cmd-launcher-chips" role="list">
          {top.map((cmd) => (
            <button
              key={cmd.slug}
              type="button"
              className="cmd-chip"
              title={cmd.description}
              disabled={disabled}
              onClick={() => onPick(cmd)}
            >
              {cmd.label}
            </button>
          ))}
          {ALL_COMMANDS.length > TOP_COUNT ? (
            <button
              type="button"
              className="cmd-chip cmd-chip-more"
              disabled={disabled}
              onClick={() => setExpanded(true)}
            >
              More…
            </button>
          ) : null}
        </div>
      ) : (
        <div className="cmd-launcher-groups">
          {grouped.map(([group, cmds]) => (
            <div key={group} className="cmd-launcher-group">
              <div className="cmd-launcher-group-label">{group}</div>
              <div className="cmd-launcher-chips">
                {cmds.map((cmd) => (
                  <button
                    key={cmd.slug}
                    type="button"
                    className="cmd-chip"
                    title={cmd.description}
                    disabled={disabled}
                    onClick={() => onPick(cmd)}
                  >
                    {cmd.label}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <button
            type="button"
            className="cmd-chip cmd-chip-less"
            disabled={disabled}
            onClick={() => setExpanded(false)}
          >
            Fewer…
          </button>
        </div>
      )}
    </div>
  );
}

const COMMAND_LAUNCHER_STYLE = `
.cmd-launcher {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  margin-bottom: 0.75rem;
}
.cmd-launcher-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  list-style: none;
}
.cmd-chip {
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 0.3rem 0.75rem;
  font-size: 0.78rem;
  background: var(--bg2);
  cursor: pointer;
  white-space: nowrap;
}
.cmd-chip:hover:not(:disabled) {
  border-color: var(--accent, var(--line));
}
.cmd-chip:disabled {
  opacity: 0.5;
  cursor: default;
}
.cmd-chip-more,
.cmd-chip-less {
  opacity: 0.7;
  font-style: italic;
}
.cmd-launcher-groups {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
  margin-top: 0.5rem;
  padding-top: 0.5rem;
  border-top: 1px dashed var(--line);
}
.cmd-launcher-group-label {
  font-size: 0.62rem;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  opacity: 0.6;
  margin-bottom: 0.3rem;
}
`;
