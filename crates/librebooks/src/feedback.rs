//! `librebooks feedback`: in-app feedback from the command line
//! (`plans/feedback.md`). Reading, resolving and exporting what people sent;
//! turning collection on and off; a collector's source tokens; a sender's
//! collector.
//!
//! Like the other server commands, these work on the data folder directly,
//! so they work while `librebooks serve` is running. Settings changes reach a
//! running server when it restarts.

use std::io::Write as _;
use std::path::{Path, PathBuf};

use anyhow::{Context, Result, anyhow, bail};
use clap::Subcommand;
use jiff::Timestamp;
use lb_feedback::{FeedbackItem, FeedbackStore, StatusFilter};
use lb_server::ops::feedback::FORWARD_SECRET;
use lb_server::ops::{self, FeedbackForward};

#[derive(Subcommand, Debug)]
pub enum FeedbackCommand {
    /// List feedback, newest first: what's open, unless asked for more.
    List {
        /// Resolved or fixed feedback too.
        #[arg(long, conflicts_with = "resolved")]
        all: bool,
        /// Only resolved or fixed feedback.
        #[arg(long)]
        resolved: bool,
    },
    /// Everything about one piece (its id, or the start of it).
    Show { id: String },
    /// Save a piece's screenshot.
    Screenshot { id: String, file: PathBuf },
    /// Mark a piece dealt with.
    Resolve {
        id: String,
        /// Who dealt with it.
        #[arg(long, default_value = "librebooks feedback")]
        by: String,
    },
    /// Open a resolved piece again.
    Reopen { id: String },
    /// Write every piece as JSON lines (no screenshots).
    Export { file: PathBuf },
    /// Offer the Feedback button and keep what people send.
    Enable,
    /// Stop offering the Feedback button (what was sent is kept).
    Disable,
    /// Servers allowed to forward feedback here (this server as a collector).
    Source {
        #[command(subcommand)]
        command: SourceCommand,
    },
    /// The collector this server forwards feedback to.
    Forward {
        #[command(subcommand)]
        command: ForwardCommand,
    },
}

#[derive(Subcommand, Debug)]
pub enum SourceCommand {
    /// Allow a server to forward here; prints its token once.
    Add {
        /// What to call it ("cad-3").
        name: String,
    },
    List,
    /// Stop accepting feedback from a server (what it sent is kept).
    Revoke {
        name: String,
    },
}

#[derive(Subcommand, Debug)]
pub enum ForwardCommand {
    /// Forward to the collector at `url`, with the token it minted for this
    /// server, read from standard input.
    Set {
        /// The collector's address (`https://books.example.com`).
        url: String,
    },
    /// Stop forwarding (what's waiting stays, and goes if it's set again).
    Clear,
    /// The collector, and what's waiting for it.
    Status,
}

pub fn run(data_dir: &Path, secret_key: Option<PathBuf>, command: FeedbackCommand) -> Result<()> {
    let state = crate::ops::state(data_dir, secret_key)?;
    let store = || ops::feedback::store(&state).map_err(|e| anyhow!(e.message));
    let now = Timestamp::now();
    match command {
        FeedbackCommand::List { all, resolved } => {
            let filter = match (all, resolved) {
                (true, _) => StatusFilter::All,
                (_, true) => StatusFilter::Resolved,
                _ => StatusFilter::Open,
            };
            let items = store()?.list(filter)?;
            if items.is_empty() {
                println!("no feedback");
            }
            for i in &items {
                println!("{}", one_line(i));
            }
        }
        FeedbackCommand::Show { id } => {
            let item = find(&store()?, &id)?;
            println!("{}", serde_json::to_string_pretty(&item)?);
        }
        FeedbackCommand::Screenshot { id, file } => {
            let store = store()?;
            let item = find(&store, &id)?;
            let png = store
                .screenshot(item.id)?
                .ok_or_else(|| anyhow!("{} has no screenshot", item.id))?;
            std::fs::write(&file, png).with_context(|| format!("writing {}", file.display()))?;
            println!("saved {}", file.display());
        }
        FeedbackCommand::Resolve { id, by } => {
            let store = store()?;
            let item = find(&store, &id)?;
            store.set_resolved(item.id, Some(&by), now)?;
            println!(
                "resolved {}; a commit that fixes it can say `{}: {}`",
                item.id,
                lb_feedback::fixes::TRAILER,
                item.fix_tag
            );
        }
        FeedbackCommand::Reopen { id } => {
            let store = store()?;
            let item = find(&store, &id)?;
            store.set_resolved(item.id, None, now)?;
            println!("reopened {}", item.id);
        }
        FeedbackCommand::Export { file } => {
            let items = store()?.list(StatusFilter::All)?;
            let mut out = std::io::BufWriter::new(
                std::fs::File::create(&file)
                    .with_context(|| format!("creating {}", file.display()))?,
            );
            for i in &items {
                serde_json::to_writer(&mut out, i)?;
                out.write_all(b"\n")?;
            }
            out.flush()?;
            println!("wrote {} to {}", items.len(), file.display());
        }
        FeedbackCommand::Enable | FeedbackCommand::Disable => {
            let on = matches!(command, FeedbackCommand::Enable);
            edit(&state, |s| s.feedback.enabled = on)?;
            println!(
                "feedback {}; restart `librebooks serve` if it is running",
                if on { "on" } else { "off" }
            );
        }
        FeedbackCommand::Source { command } => match command {
            SourceCommand::Add { name } => {
                let token = store()?.add_source(&name, now)?;
                println!("{token}");
                eprintln!(
                    "That's {name}'s token, shown only this once. On {name}, run\n  \
                     librebooks feedback forward set <this server's address>\n\
                     and paste it in."
                );
                if !state.ops.settings().feedback.enabled {
                    eprintln!("Feedback is off here: `librebooks feedback enable` to accept it.");
                }
            }
            SourceCommand::List => {
                for s in store()?.sources()? {
                    let used = s.last_used_at.map_or_else(
                        || "never used".to_owned(),
                        |t| {
                            format!(
                                "last used {t}{}",
                                s.last_used_ip
                                    .map(|ip| format!(" from {ip}"))
                                    .unwrap_or_default()
                            )
                        },
                    );
                    println!("{}  (added {}, {used})", s.name, s.created_at);
                }
            }
            SourceCommand::Revoke { name } => {
                store()?.revoke_source(&name)?;
                println!("revoked {name}");
            }
        },
        FeedbackCommand::Forward { command } => match command {
            ForwardCommand::Set { url } => {
                let token = crate::ops::read_stdin()?;
                if !token.trim().starts_with(lb_feedback::SOURCE_PREFIX) {
                    bail!(
                        "that isn't a source token (they start {}); make one on the collector with \
                         `librebooks feedback source add <name>`",
                        lb_feedback::SOURCE_PREFIX
                    );
                }
                state.ops.secrets.set(FORWARD_SECRET, token.trim())?;
                edit(&state, |s| {
                    s.feedback.forward = Some(FeedbackForward {
                        url: url.trim().trim_end_matches('/').to_owned(),
                        token_ref: format!("{}{FORWARD_SECRET}", lb_server::secrets::SCHEME),
                    });
                })?;
                store()?.retry_now(now)?;
                println!(
                    "forwarding feedback to {url}; restart `librebooks serve` if it is running"
                );
                if !state.ops.settings().feedback.enabled {
                    println!("Feedback is off here: `librebooks feedback enable` to collect it.");
                }
            }
            ForwardCommand::Clear => {
                edit(&state, |s| s.feedback.forward = None)?;
                state.ops.secrets.delete(FORWARD_SECRET)?;
                println!("not forwarding feedback; restart `librebooks serve` if it is running");
            }
            ForwardCommand::Status => {
                let f = state.ops.settings().feedback;
                println!("collecting:  {}", if f.enabled { "on" } else { "off" });
                match &f.forward {
                    Some(fwd) => println!("forwarding:  to {}", fwd.url),
                    None => println!("forwarding:  off"),
                }
                let o = store()?.outbox()?;
                println!("sent:        {}", o.sent);
                println!("waiting:     {}", o.waiting);
                if let Some(t) = o.last_sent_at {
                    println!("last sent:   {t}");
                }
                if let Some(e) = o.last_error {
                    println!("last error:  {e}");
                }
            }
        },
    }
    Ok(())
}

fn edit(state: &lb_server::AppState, f: impl FnOnce(&mut ops::ServerSettings)) -> Result<()> {
    let rt = tokio::runtime::Runtime::new()?;
    rt.block_on(ops::edit_settings(state, f))
        .map_err(|e| anyhow!(e.message))?;
    Ok(())
}

/// A piece by its id, or the start of one (as `list` prints them).
fn find(store: &FeedbackStore, which: &str) -> Result<FeedbackItem> {
    let which = which.trim().to_ascii_lowercase();
    let matches: Vec<FeedbackItem> = store
        .list(StatusFilter::All)?
        .into_iter()
        .filter(|i| i.id.to_string().starts_with(&which) || i.fix_tag == which)
        .collect();
    match matches.len() {
        1 => Ok(matches.into_iter().next().expect("one")),
        0 => bail!("no feedback matches {which:?}"),
        n => bail!("{n} pieces of feedback start {which:?}; give more of the id"),
    }
}

fn one_line(i: &FeedbackItem) -> String {
    let id = i.id.to_string();
    let status = match (&i.fixed_in, &i.resolved_at) {
        (Some(r), _) => format!("fixed in {r}"),
        (None, Some(_)) => "resolved".to_owned(),
        (None, None) => "open".to_owned(),
    };
    let from = i
        .source
        .as_deref()
        .map(|s| format!(" via {s}"))
        .unwrap_or_default();
    let target = i
        .context
        .target
        .as_ref()
        .and_then(|t| t.name.clone().or_else(|| t.text.clone()))
        .map(|n| format!(" on \"{n}\""))
        .unwrap_or_default();
    let window = i
        .context
        .window
        .as_deref()
        .map(|w| format!(" in {w}"))
        .unwrap_or_default();
    let comment: String = i
        .comment
        .lines()
        .next()
        .unwrap_or("")
        .chars()
        .take(80)
        .collect();
    format!(
        "{}  {}  {status:<16} {}{from}{window}{target}: {comment}",
        &id[..8],
        i.created_at.strftime("%Y-%m-%d %H:%MZ"),
        i.author.name
    )
}
