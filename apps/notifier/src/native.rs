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

// Error descriptions and metadata could include notification content.
fn failed(operation: &str, error: *mut NSError) -> bool {
    let Some(error) = NonNull::new(error) else {
        return false;
    };
    // SAFETY: Completion handlers pass their live NSError directly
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

use block2::DynBlock;
use objc2::{DefinedClass, MainThreadMarker, define_class, msg_send, runtime::ProtocolObject};
use objc2_app_kit::{
    NSApplication, NSRunningApplication, NSWorkspace, NSWorkspaceOpenConfiguration,
};
use objc2_foundation::{NSArray, NSObject, NSObjectProtocol, NSURL};
use objc2_user_notifications::{
    UNNotificationDefaultActionIdentifier, UNNotificationResponse, UNUserNotificationCenterDelegate,
};
use std::path::{Path, PathBuf};

fn enclosing_app(exe: &Path) -> Option<&Path> {
    let app = exe.ancestors().nth(6)?;
    (app.is_absolute()
        && app.extension()? == "app"
        && exe.strip_prefix(app).ok()?
            == Path::new("Contents/Helpers/Notifier.app/Contents/MacOS/notifier"))
    .then_some(app)
}

fn activation_target(exe: &Path) -> Option<(PathBuf, PathBuf)> {
    let app = enclosing_app(exe)?;
    let marker = exe
        .parent()?
        .parent()?
        .join("Resources/notification-activation");
    Some((app.to_owned(), marker))
}

fn open_marker((app, marker): &(PathBuf, PathBuf)) -> bool {
    let (Some(app), Some(marker)) = (NSURL::from_file_path(app), NSURL::from_file_path(marker))
    else {
        return false;
    };
    let config = NSWorkspaceOpenConfiguration::configuration();
    config.setActivates(true);
    config.setAddsToRecentItems(false);
    config.setPromptsUserIfNeeded(false);
    let (send, receive) = mpsc::channel();
    let callback = RcBlock::new(move |_: *mut NSRunningApplication, error: *mut NSError| {
        let _ = send.send(!failed("open", error));
    });
    NSWorkspace::sharedWorkspace().openURLs_withApplicationAtURL_configuration_completionHandler(
        &NSArray::from_retained_slice(&[marker]),
        &app,
        &config,
        Some(&callback),
    );
    drop(callback);
    receive.recv().unwrap_or(false)
}

define_class!(
    // SAFETY: NSObject is the direct superclass, with no extra thread-affine state.
    #[unsafe(super(NSObject))]
    #[ivars = (PathBuf, PathBuf)]
    struct ClickDelegate;

    // SAFETY: Inherits the NSObject protocol implementations.
    unsafe impl NSObjectProtocol for ClickDelegate {}

    // SAFETY: The selector and argument types follow UNUserNotificationCenterDelegate.
    // Only immutable path data is shared with the callback queue.
    unsafe impl UNUserNotificationCenterDelegate for ClickDelegate {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn received(
            &self,
            _: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &DynBlock<dyn Fn()>,
        ) {
            // SAFETY: The framework provides this constant for the lifetime of the process.
            let clicked = response
                .actionIdentifier()
                .isEqualToString(unsafe { UNNotificationDefaultActionIdentifier });
            let ok = !clicked || open_marker(self.ivars());
            done.call(());
            std::process::exit(if ok { 0 } else { 1 });
        }
    }
);

/// LaunchServices supplies no mode on a banner click. A bare launch never opens
/// the shell on its own. Only the framework's default action can do that.
pub fn listen() -> Result<(), FrameworkError> {
    use objc2::AnyThread;
    let exe = std::env::current_exe().map_err(|_| FrameworkError)?;
    let target = activation_target(&exe).ok_or(FrameworkError)?;
    let mtm = MainThreadMarker::new().ok_or(FrameworkError)?;
    let app = NSApplication::sharedApplication(mtm);
    let object = ClickDelegate::alloc().set_ivars(target);
    // SAFETY: All ivars are initialized and NSObject init takes no arguments.
    let delegate: objc2::rc::Retained<ClickDelegate> = unsafe { msg_send![super(object), init] };
    let center = UNUserNotificationCenter::currentNotificationCenter();
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(10));
        std::process::exit(2);
    });
    app.run();
    Ok(())
}

#[test]
fn click_target_is_the_enclosing_app_only() {
    let suffix = "Contents/Helpers/Notifier.app/Contents/MacOS/notifier";
    let app = Path::new("/Apps With Spaces/躬行.app");
    assert_eq!(enclosing_app(&app.join(suffix)), Some(app));
    for bad in ["relative.app", "/tmp/other", "/A.app/Contents"] {
        assert!(enclosing_app(&Path::new(bad).join(suffix)).is_none());
    }
    assert!(enclosing_app(&app.join("Contents/MacOS/notifier")).is_none());
}

#[test]
fn activation_target_pairs_the_enclosing_app_with_its_marker() {
    let suffix = "Contents/Helpers/Notifier.app/Contents/MacOS/notifier";
    for app in ["/Applications/talktalk.app", "/Apps With Spaces/躬行.app"].map(Path::new) {
        let marker =
            app.join("Contents/Helpers/Notifier.app/Contents/Resources/notification-activation");
        assert_eq!(
            activation_target(&app.join(suffix)),
            Some((app.to_owned(), marker))
        );
    }
    for bad in ["relative.app", "/tmp/other", "/A.app/Contents"] {
        assert_eq!(activation_target(&Path::new(bad).join(suffix)), None);
    }
    assert_eq!(
        activation_target(Path::new("/A.app/Contents/MacOS/notifier")),
        None
    );
}
