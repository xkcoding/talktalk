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
        Command::Post { id, title, body } => match permission {
            Permission::Denied => return Ok(3),
            Permission::NotDetermined => return Ok(4),
            Permission::Authorized | Permission::Provisional => native::add(id, title, body)?,
        },
    }
    Ok(0)
}

fn main() -> ExitCode {
    let args: Result<Vec<_>, _> = std::env::args_os()
        .skip(1)
        .map(|s| s.into_string())
        .collect();
    let Ok(args) = args else {
        return ExitCode::from(2);
    };
    let Some(command) = parse(&args) else {
        return ExitCode::from(2);
    };
    ExitCode::from(run(command).unwrap_or(1))
}
