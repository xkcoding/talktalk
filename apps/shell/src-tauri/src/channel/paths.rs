//! Control directory, socket path, and owner token resolution (no creation, no caching).

use std::path::{Path, PathBuf};

use super::frames::{BridgeError, UNIX_PATH_MAX};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ControlPaths {
    pub control_dir: PathBuf,
    pub socket_path: PathBuf,
    pub token_path: PathBuf,
}

impl ControlPaths {
    pub fn from_control_dir(control_dir: PathBuf) -> Self {
        let run_dir = control_dir.join("run");
        let socket_path = run_dir.join("core.sock");
        let token_path = run_dir.join("owner.token");
        Self {
            control_dir,
            socket_path,
            token_path,
        }
    }

    /// Resolve control directory from `TALKTALK_CONTROL_DIR` or
    /// `$HOME/Library/Application Support/talktalk`. Never creates directories or files.
    pub fn resolve_default() -> Option<Self> {
        if let Ok(explicit) = std::env::var("TALKTALK_CONTROL_DIR")
            && !explicit.is_empty()
        {
            return Some(Self::from_control_dir(PathBuf::from(explicit)));
        }
        let home = std::env::var("HOME").ok()?;
        if home.is_empty() {
            return None;
        }
        let dir = PathBuf::from(home)
            .join("Library")
            .join("Application Support")
            .join("talktalk");
        Some(Self::from_control_dir(dir))
    }

    pub fn validate_socket_path_len(&self) -> Result<(), BridgeError> {
        validate_unix_socket_path(&self.socket_path)
    }

    /// Check path length, confirm the control directory and token file exist (without creating
    /// anything), and read the current owner token fresh from disk.
    pub fn read_token_for_connect(&self) -> Result<String, BridgeError> {
        self.validate_socket_path_len()?;
        if !self.control_dir.is_dir() || !self.token_path.is_file() {
            return Err(BridgeError::core_not_installed());
        }
        let raw = std::fs::read_to_string(&self.token_path)
            .map_err(|_| BridgeError::core_not_installed())?;
        let token = raw.trim().to_owned();
        if token.is_empty() {
            return Err(BridgeError::core_not_installed());
        }
        Ok(token)
    }
}

pub fn validate_unix_socket_path(path: &Path) -> Result<(), BridgeError> {
    if path.as_os_str().as_encoded_bytes().len() >= UNIX_PATH_MAX {
        return Err(BridgeError::socket_path_too_long());
    }
    Ok(())
}
