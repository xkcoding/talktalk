//! The nested LSUIElement app. Only a permission word may go to stdout.
#![forbid(unsafe_code)]

use std::process::ExitCode;

use talktalk_notifier::{self as native, Permission};

#[derive(Debug, PartialEq)]
enum Command<'a> {
    Status,
    Request,
    Post {
        id: &'a str,
        title: &'a str,
        body: &'a str,
    },
}

fn parse(args: &[String]) -> Option<Command<'_>> {
    match args {
        [mode] if mode == "status" => Some(Command::Status),
        [mode] if mode == "request" => Some(Command::Request),
        [mode, key, id, heading, title, text, body]
            if mode == "post"
                && key == "--id"
                && !id.is_empty()
                && heading == "--title"
                && text == "--body" =>
        {
            Some(Command::Post { id, title, body })
        }
        _ => None,
    }
}

fn post(permission: Permission, add: impl FnOnce() -> Result<(), native::FrameworkError>) -> u8 {
    match permission {
        Permission::Denied => 3,
        Permission::NotDetermined => 4,
        Permission::Authorized | Permission::Provisional => u8::from(add().is_err()),
    }
}

fn run(command: Command<'_>) -> Result<u8, native::FrameworkError> {
    let permission = native::status()?;
    match command {
        Command::Status => println!("{}", permission.word()),
        Command::Request => {
            let state = match permission {
                Permission::NotDetermined => native::request()?,
                other => other,
            };
            println!("{}", state.word());
        }
        Command::Post { id, title, body } => {
            return Ok(post(permission, || native::add(id, title, body)));
        }
    }
    Ok(0)
}

fn dispatch(args: &[String]) -> ExitCode {
    let Some(command) = parse(args) else {
        return ExitCode::from(2);
    };
    ExitCode::from(run(command).unwrap_or(1))
}

fn main() -> ExitCode {
    let args: Result<Vec<_>, _> = std::env::args_os()
        .skip(1)
        .map(|s| s.into_string())
        .collect();
    let Ok(args) = args else {
        return ExitCode::from(2);
    };
    if args.is_empty() {
        return ExitCode::from(if native::listen().is_ok() { 0 } else { 2 });
    }
    dispatch(&args)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn modes_preserve_unicode_and_argument_boundaries() {
        assert_eq!(parse(&["status".into()]), Some(Command::Status));
        assert_eq!(parse(&["request".into()]), Some(Command::Request));
        let args = [
            "post",
            "--id",
            "notify:a",
            "--title",
            "躬行 · 任务",
            "--body",
            "--id",
        ]
        .map(String::from);
        assert_eq!(
            parse(&args),
            Some(Command::Post {
                id: "notify:a",
                title: "躬行 · 任务",
                body: "--id"
            })
        );
    }

    #[test]
    fn invalid_input_exits_two_before_accessing_notifications() {
        for args in [
            "unknown",
            "status x",
            "request --force",
            "post",
            "post --id x --title y --body",
            "post --id x --id y --body z",
            "post --id x --title y --body z extra",
        ] {
            assert_eq!(
                dispatch(
                    &args
                        .split_whitespace()
                        .map(String::from)
                        .collect::<Vec<_>>()
                ),
                ExitCode::from(2)
            );
        }
    }

    #[test]
    fn post_never_adds_without_permission_and_propagates_completion() {
        for (state, word, code) in [
            (Permission::Denied, "denied", 3),
            (Permission::NotDetermined, "not_determined", 4),
            (Permission::Provisional, "provisional", 0),
            (Permission::Authorized, "authorized", 0),
        ] {
            let mut added = false;
            assert_eq!(state.word(), word);
            assert_eq!(
                post(state, || {
                    added = true;
                    Ok(())
                }),
                code
            );
            assert_eq!(added, code == 0);
        }
        assert_eq!(
            post(Permission::Authorized, || Err(native::FrameworkError)),
            1
        );
    }
}
