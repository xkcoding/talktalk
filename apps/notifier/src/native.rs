//! Keep framework objects inside their callbacks. Only plain values cross threads.
use std::{ptr::NonNull, sync::mpsc};

use block2::RcBlock;
use objc2::runtime::Bool;
use objc2_foundation::{NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNAuthorizationStatus, UNMutableNotificationContent,
    UNNotificationRequest, UNNotificationSettings, UNUserNotificationCenter,
};

#[derive(Clone, Copy)]
pub enum Permission {
    Authorized,
    Provisional,
    Denied,
    NotDetermined,
}

impl Permission {
    pub fn word(self) -> &'static str {
        match self {
            Self::Authorized => "authorized",
            Self::Provisional => "provisional",
            Self::Denied => "denied",
            Self::NotDetermined => "not_determined",
        }
    }
}

#[derive(Debug)]
pub struct FrameworkError;

// Report only the operation and system error code. An NSError description
// or userInfo could include notification content.
fn failed(operation: &str, error: *mut NSError) -> bool {
    let Some(error) = NonNull::new(error) else {
        return false;
    };
    // SAFETY: Both completion handlers pass their live NSError directly
    // to this private function. The borrow ends before the callback returns.
    let error = unsafe { error.as_ref() };
    eprintln!("{operation}: {} ({})", error.domain(), error.code());
    true
}

pub fn status() -> Result<Permission, FrameworkError> {
    let (send, receive) = mpsc::channel();
    let callback = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
        // SAFETY: UserNotifications supplies a live non-null settings object for
        // the duration of this callback. The reference never leaves this call.
        let state = unsafe { settings.as_ref() }.authorizationStatus();
        let permission = match state {
            UNAuthorizationStatus::Authorized => Ok(Permission::Authorized),
            UNAuthorizationStatus::Provisional => Ok(Permission::Provisional),
            UNAuthorizationStatus::Denied => Ok(Permission::Denied),
            UNAuthorizationStatus::NotDetermined => Ok(Permission::NotDetermined),
            _ => Err(FrameworkError),
        };
        let _ = send.send(permission);
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .getNotificationSettingsWithCompletionHandler(&callback);
    drop(callback);
    receive.recv().map_err(|_| FrameworkError)?
}

pub fn add(id: &str, title: &str, body: &str) -> Result<(), FrameworkError> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(id),
        &content,
        None,
    );
    let (send, receive) = mpsc::channel();
    let callback = RcBlock::new(move |error: *mut NSError| {
        let _ = send.send(if failed("add", error) {
            Err(FrameworkError)
        } else {
            Ok(())
        });
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .addNotificationRequest_withCompletionHandler(&request, Some(&callback));
    drop(callback);
    receive.recv().map_err(|_| FrameworkError)?
}

/// Shell onboarding only. A live system prompt can remain open indefinitely.
pub fn request() -> Result<Permission, FrameworkError> {
    let (send, receive) = mpsc::channel();
    let callback = RcBlock::new(move |_: Bool, error: *mut NSError| {
        failed("requestAuthorization", error);
        let _ = send.send(());
    });
    UNUserNotificationCenter::currentNotificationCenter()
        .requestAuthorizationWithOptions_completionHandler(
            UNAuthorizationOptions::Alert,
            &callback,
        );
    drop(callback);
    receive.recv().map_err(|_| FrameworkError)?;
    // A failed first registration can leave authorization undetermined (S5b).
    // Never turn a framework error into a denial or trigger another prompt.
    status()
}
