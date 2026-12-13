use super::Result;
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
    path::Path,
};

// Check the opened object before changing permissions. Never chmod a
// symlink target, another user's file or an alias for another log.
fn secure(path: &Path, uid: u32, directory: bool, mode: u32) -> Result<()> {
    let before = path.symlink_metadata()?;
    if before.uid() != uid
        || !(if directory {
            before.is_dir()
        } else {
            before.is_file() && before.nlink() == 1
        })
    {
        return Err("unsafe_log".into());
    }
    let file = fs::File::open(path)?;
    let actual = file.metadata()?;
    if before.dev() != actual.dev() || before.ino() != actual.ino() {
        return Err("unsafe_log".into());
    }
    if actual.mode() & 0o7777 != mode {
        file.set_permissions(fs::Permissions::from_mode(mode))?;
    }
    Ok(())
}

pub(super) fn prepare(dir: &Path, uid: u32) -> Result<()> {
    // macOS may alias an ancestor (e.g. /var -> /private/var). Resolve
    // only the parent. Leave both owned entries intact for symlink_metadata.
    let parent = dir.parent().ok_or("invalid_path")?;
    let name = dir.file_name().ok_or("invalid_path")?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(parent)?;
    let dir = parent.canonicalize()?.join(name);
    if let Err(err) = fs::DirBuilder::new().mode(0o700).create(&dir)
        && err.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(err.into());
    }
    secure(&dir, uid, true, 0o700)?;
    let log = dir.join("launchd.log");
    match fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&log)
    {
        Ok(_) => (),
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(err) => return Err(err.into()),
    }
    secure(&log, uid, false, 0o600)
}
