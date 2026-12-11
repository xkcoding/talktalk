//! Owner-channel bridge: frame validation, control paths, and host session state machine.

pub mod frames;
pub mod io;
pub mod paths;
pub mod session;
pub mod validate;

#[cfg(test)]
mod tests;
