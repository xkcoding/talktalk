//! Owner-channel bridge: frame validation, control paths, host session, and Tauri commands.

pub mod commands;
pub mod frames;
mod handshake;
pub mod io;
pub mod paths;
pub mod session;
pub mod validate;

#[cfg(test)]
mod commands_tests;
#[cfg(test)]
mod handshake_tests;
#[cfg(test)]
mod isolation_tests;
#[cfg(test)]
mod paths_tests;
#[cfg(test)]
mod tests;
