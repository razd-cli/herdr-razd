// The full run history of the razd-tasks panel, as a dialog. The panel writes it
// to shared("razd-tasks.history"); its "all" button opens this.
// Also: `herdr-app do mod.open --name razd-tasks-history`.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, shared, setShared, props, closeOverlay, checking } from "herdr";

const HISTORY = "razd-tasks.history";

const timeAgo = (ms) => {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};

export default class History extends View {
  init(_props, cx) {
    this.id = checking() ? null : props()?.overlay ?? null;
  }

  render(cx) {
    const t = theme();
    const raw = shared(HISTORY);
    const history = Array.isArray(raw) ? raw : [];
    const close = () => {
      if (this.id) closeOverlay(this.id);
    };
    return v_flex()
      .id("razd-history-dialog")
      .size_full()
      .bg(t.surface)
      .p(12)
      .gap(6)
      .text_size(12.5)
      .children([
        h_flex()
          .h(22)
          .gap(6)
          .items_center()
          .child(div().flex_none().font_semibold().text_color(t.foreground).child("Run history"))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(`${history.length}`))
          .child(div().flex_1())
          .child(
            div()
              .id("clear-history")
              .px(6)
              .py(2)
              .rounded(5)
              .cursor_pointer()
              .text_size(11)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => {
                setShared(HISTORY, []);
                cx.notify();
              })
              .child("clear all"),
          )
          .child(
            div()
              .id("close-history")
              .h(20)
              .w(20)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(4)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(close)
              .child(svg("mods/razd-tasks/close.svg").size(11)),
          ),
        div()
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(1)
          .flex_col()
          .when(!history.length, (el) => el.child(div().p(2).text_size(11).text_color(t.dim).child("Nothing run yet")))
          .children(
            history.map((entry) =>
              h_flex()
                .id(`h-${entry.id}`)
                .h(22)
                .px(4)
                .gap(8)
                .items_center()
                .rounded(4)
                .hover((s) => s.bg(t.hover))
                .tooltip(`${entry.what}\n${new Date(entry.at).toLocaleString()}`)
                .child(div().flex_none().w(52).text_size(11).text_color(t.dim).child(timeAgo(entry.at)))
                .child(div().flex_none().max_w(140).truncate().font_semibold().text_color(t.foreground).child(entry.task))
                .child(div().flex_none().text_size(11).text_color(t.dim).child("→"))
                .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.accent).child(entry.where))
                .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(entry.what)),
            ),
          ),
      ]);
  }
}
