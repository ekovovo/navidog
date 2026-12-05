//! Minimal shims for `pub(crate)` helpers in `nsh-base v0.8.1` used by `data_table`.

use nsh_core::{element::Style, prelude::*};

pub(crate) fn cell_height() -> Points {
    text_metrics("", "0").height
}

pub(crate) fn row_height(line_height: Points) -> Points {
    if nsh_base::terminal::is_terminal() {
        cell_height()
    } else {
        line_height
    }
}

pub(crate) fn merge_styles<'a, I>(styles: I) -> Style
where
    I: IntoIterator<Item = &'a Style>,
    I::IntoIter: Clone,
{
    let styles = styles.into_iter();
    let mut first_two = styles.clone();
    match (first_two.next(), first_two.next()) {
        (None, _) => return Style::default(),
        (Some(style), None) => return style.clone(),
        _ => {}
    }
    if styles.clone().any(Style::is_typed) {
        return styles.fold(Style::default(), |all, s| all.then(s));
    }
    let mut decls = styles.flat_map(Style::decls).peekable();
    if decls.peek().is_none() {
        return Style::default();
    }
    Style::from_decls(decls.cloned())
}

pub(crate) fn state_part_style<E: Element>(
    el: E,
    typed: bool,
    style: impl Fn() -> Style + 'static,
) -> E {
    if typed {
        el.state_inline_style(style)
    } else {
        el.inline_style(style)
    }
}
