/* The chrome T3 Code's color roles cannot reach. sndrgrdn.theme puts the
   radius and font variables in front of this file, so corners follow Gary's
   radius scale and the text follows ~/.config/gary/theme.json. Colors mix the
   foreground over the background at 4/8/12/18/40%, as the Omarchy shell does.
   Only T3 Code's stable selectors belong here: its class names change between
   releases, its data-slot names do not. */

/* Framed surfaces take Gary's surface radius. */
[data-slot="composer-host"],
[data-slot="menu-popup"],
[data-slot="popover-popup"],
[data-slot="dialog-popup"],
[data-slot="tooltip-popup"],
[data-thread-details-card],
.chat-markdown-codeblock {
  border-radius: var(--omarchy-radius) !important;
}

/* Controls take the smaller control radius. */
[data-slot="button"],
[data-slot="input"],
[data-slot="select-trigger"],
[data-thread-item],
[data-user-message-bubble] {
  border-radius: var(--omarchy-control-radius) !important;
}

/* Menus and dialogs: flat, framed in the foreground. */
[data-slot="menu-popup"],
[data-slot="popover-popup"],
[data-slot="dialog-popup"] {
  background: {{ background }} !important;
  border: 2px solid {{ foreground }} !important;
  box-shadow: none !important;
}
[data-slot="tooltip-popup"] {
  background: {{ mix background foreground 4% }} !important;
  color: {{ foreground }} !important;
  border: 1px solid {{ mix background foreground 40% }} !important;
  box-shadow: none !important;
}

/* Controls: the shell's normal border, the accent while focused. */
[data-slot="input"],
[data-slot="select-trigger"] {
  border-color: {{ mix background foreground 40% }} !important;
  box-shadow: none !important;
}
[data-slot="input"]:focus-within,
[data-slot="select-trigger"]:focus-visible {
  border-color: {{ accent }} !important;
}

[data-slot="composer-host"] {
  background: {{ background }} !important;
  border: 1px solid {{ mix background foreground 40% }} !important;
  box-shadow: none !important;
}
[data-slot="composer-host"]:focus-within {
  border-color: {{ accent }} !important;
  box-shadow: inset 0 0 0 1px {{ accent }} !important;
}

/* Segmented groups: separate framed buttons, as the shell's button group. */
[data-slot="toggle-group"][data-variant="segmented"] {
  background: transparent !important;
  border: 0 !important;
  box-shadow: none !important;
  padding: 0 !important;
  gap: 6px !important;
}
[data-slot="toggle-group"][data-variant="segmented"] [data-slot="separator"] {
  display: none !important;
}
[data-slot="toggle-group"][data-variant="segmented"] [data-slot="toggle"] {
  background: {{ mix background foreground 4% }} !important;
  color: {{ foreground }} !important;
  border: 1px solid {{ mix background foreground 40% }} !important;
  border-radius: var(--omarchy-control-radius) !important;
  box-shadow: none !important;
}
[data-slot="toggle-group"][data-variant="segmented"] [data-slot="toggle"]::before {
  box-shadow: none !important;
}
[data-slot="toggle-group"][data-variant="segmented"] [data-slot="toggle"]:hover:not([data-pressed]) {
  background: {{ mix background foreground 8% }} !important;
  border-color: {{ mix background foreground 25% }} !important;
}
[data-slot="toggle-group"][data-variant="segmented"] [data-slot="toggle"][data-pressed] {
  background: {{ mix background foreground 18% }} !important;
  border-color: {{ mix background foreground 18% }} !important;
  font-weight: 700;
}

[data-user-message-bubble] {
  border: 1px solid {{ mix background foreground 25% }} !important;
}
.chat-markdown-codeblock,
[data-thread-details-card] {
  border: 1px solid {{ mix background foreground 12% }} !important;
  box-shadow: none !important;
}

::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: {{ muted }}; border-radius: var(--omarchy-control-radius); }
::-webkit-scrollbar-thumb:hover { background: {{ dark_foreground }}; }
[data-slot="scroll-area-thumb"] { background: {{ muted }} !important; }

::selection { background: {{ selection_background }}; color: {{ bright_foreground }}; }
