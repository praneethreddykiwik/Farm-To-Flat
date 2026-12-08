import ActivityKit
import ExpoModulesCore
import UIKit

/// JS side of the general Dynamic Island card (src/lib/islandCardNative.js). A module of its own,
/// so the app can tell an iPhone build that has it from one made before it existed.
public class IslandCardModule: Module {
  public func definition() -> ModuleDefinition {
    Name("IslandCard")

    /// A push token for a card arrived or changed (only for cards started with `push: true`).
    Events("onPushToken")

    /// iOS 17 and later (buttons in a Live Activity), and switched on in Settings.
    Function("isSupported") { () -> Bool in
      guard #available(iOS 17.0, *) else { return false }
      return ActivityAuthorizationInfo().areActivitiesEnabled
    }

    /// iOS 26 can hold a card and show it at a set time without the app being open.
    Function("canSchedule") { () -> Bool in
      if #available(iOS 26.0, *) { return true }
      return false
    }

    /// Every card iOS holds for us: waiting for its time ("pending"), showing ("active") or old ("stale").
    AsyncFunction("list") { () -> [[String: Any]] in
      guard #available(iOS 17.0, *) else { return [] }
      return Activity<IslandCardAttributes>.activities
        .filter { $0.activityState != .ended && $0.activityState != .dismissed }
        .map { a in
          var row: [String: Any] = [
            "activityId": a.id, "kind": a.attributes.kind, "id": a.attributes.id,
            "sig": a.attributes.sig, "token": a.content.state.token,
            "endsAtMs": a.content.state.endsAtMs,
            "state": String(describing: a.activityState),
          ]
          if let v = a.content.state.answered { row["answered"] = v }
          if let t = a.pushToken { row["pushToken"] = Self.hex(t) }
          return row
        }
    }

    /// Show a card now, or (iOS 26+) at `opts.startAtMs`. Replaces an earlier card of the same kind
    /// and id and leaves every other card alone. Returns the activity's id, or nil when it was not
    /// put up.
    AsyncFunction("start") { (card: CardContentRecord, opts: CardStartRecord) async throws -> String? in
      guard #available(iOS 17.0, *), ActivityAuthorizationInfo().areActivitiesEnabled else {
        return nil
      }
      guard !card.kind.isEmpty, !card.id.isEmpty else { return nil }
      await Self.end(kind: card.kind, id: card.id)
      let attributes = IslandCardAttributes(kind: card.kind, id: card.id, sig: card.sig)
      let state = card.state(answered: nil)
      let content = ActivityContent(
        state: state, staleDate: state.endsAt, relevanceScore: opts.relevance)
      let push: PushType? = opts.push ? .token : nil
      let activity: Activity<IslandCardAttributes>
      if let startAtMs = opts.startAtMs {
        guard #available(iOS 26.0, *) else { return nil }
        activity = try Activity.request(
          attributes: attributes, content: content, pushType: push, style: .standard,
          alertConfiguration: Self.alert(opts.alertTitle, opts.alertBody, fallback: state),
          start: Date(timeIntervalSince1970: startAtMs / 1000))
        // The system opens it with a sound at its time; we must not open it a second time.
        IslandCardPopped.add(activity.id)
      } else {
        activity = try Activity.request(attributes: attributes, content: content, pushType: push)
      }
      if opts.push { self.watchPushToken(activity) }
      return activity.id
    }

    /// New words on a card that is already up (or waiting). An answered card is left alone.
    /// With `alert`, the island opens and the phone makes its sound.
    AsyncFunction("update") { (card: CardContentRecord, alert: Bool) async -> Bool in
      guard #available(iOS 17.0, *) else { return false }
      var done = false
      for a in Activity<IslandCardAttributes>.activities
      where a.attributes.kind == card.kind && a.attributes.id == card.id {
        guard a.content.state.answered == nil else { continue }
        let state = card.state(answered: nil)
        let content = ActivityContent(
          state: state, staleDate: state.endsAt, relevanceScore: a.content.relevanceScore)
        if alert {
          await a.update(content, alertConfiguration: Self.alert(nil, nil, fallback: state))
        } else {
          await a.update(content)
        }
        done = true
      }
      return done
    }

    /// End one card (`id` given) or every card of a kind (`id` nil).
    AsyncFunction("end") { (kind: String, id: String?) async in
      guard #available(iOS 17.0, *) else { return }
      await Self.end(kind: kind, id: id)
    }

    AsyncFunction("endAll") { () async in
      guard #available(iOS 17.0, *) else { return }
      for a in Activity<IslandCardAttributes>.activities {
        await a.end(nil, dismissalPolicy: .immediate)
      }
    }

    /// Answers pressed on cards since the last call: { kind, id, value, token, at }.
    AsyncFunction("takeAnswers") { () -> [[String: Any]] in IslandCardAnswers.take() }

    /// A card started while the app is open sits collapsed. The first time the app is left, open it
    /// once so the question is actually seen.
    OnAppEntersBackground {
      guard #available(iOS 17.0, *) else { return }
      Self.popOnce()
    }
  }

  static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }

  @available(iOS 17.0, *)
  static func end(kind: String, id: String?) async {
    for a in Activity<IslandCardAttributes>.activities
    where a.attributes.kind == kind && (id == nil || a.attributes.id == id) {
      await a.end(nil, dismissalPolicy: .immediate)
    }
  }

  @available(iOS 17.0, *)
  static func alert(
    _ title: String?, _ body: String?, fallback s: IslandCardAttributes.ContentState
  ) -> AlertConfiguration {
    let t = (title?.isEmpty == false) ? title! : s.title
    let b = (body?.isEmpty == false) ? body! : s.body
    return AlertConfiguration(title: "\(t)", body: "\(b)", sound: .default)
  }

  /// Hand each push token for this card to JavaScript as it arrives. Nothing is sent anywhere here.
  @available(iOS 17.0, *)
  func watchPushToken(_ activity: Activity<IslandCardAttributes>) {
    Task { [weak self] in
      for await data in activity.pushTokenUpdates {
        self?.sendEvent(
          "onPushToken",
          [
            "activityId": activity.id, "kind": activity.attributes.kind,
            "id": activity.attributes.id, "pushToken": Self.hex(data),
          ])
      }
    }
  }

  @available(iOS 17.0, *)
  static func popOnce() {
    guard
      let a = Activity<IslandCardAttributes>.activities.first(where: {
        $0.activityState == .active && $0.content.state.answered == nil
          && $0.content.state.endsAt > .now && !IslandCardPopped.has($0.id)
      })
    else { return }
    IslandCardPopped.add(a.id)
    let app = UIApplication.shared
    var task: UIBackgroundTaskIdentifier = .invalid
    task = app.beginBackgroundTask { app.endBackgroundTask(task) }
    let held = task
    Task {
      try? await Task.sleep(nanoseconds: 900_000_000)
      await a.update(
        a.content, alertConfiguration: Self.alert(nil, nil, fallback: a.content.state))
      await MainActor.run { app.endBackgroundTask(held) }
    }
  }
}

struct CardButtonRecord: Record {
  @Field var label: String = ""
  @Field var style: String = "secondary"
  @Field var action: String = "open"
  @Field var value: String = ""
  @Field var icon: String?
  @Field var done: String?

  @available(iOS 17.0, *)
  func button() -> IslandCardAttributes.Button {
    .init(label: label, style: style, action: action, value: value, icon: icon, done: done)
  }
}

struct CardContentRecord: Record {
  @Field var kind: String = ""
  @Field var id: String = ""
  @Field var sig: String = ""
  @Field var title: String = ""
  @Field var body: String = ""
  @Field var detail: String?
  @Field var pill: String = ""
  @Field var symbol: String = "bell.fill"
  @Field var timeMs: Double?
  @Field var buttons: [CardButtonRecord] = []
  @Field var afterAnswer: String?
  @Field var staleButton: CardButtonRecord?
  @Field var tapRoute: String?
  @Field var endsAtMs: Double = 0
  @Field var clearsNotification: String?
  @Field var token: String = ""

  @available(iOS 17.0, *)
  func state(answered: String?) -> IslandCardAttributes.ContentState {
    .init(
      title: title, body: body, detail: detail, pill: pill, symbol: symbol, timeMs: timeMs,
      buttons: buttons.prefix(3).map { $0.button() }, afterAnswer: afterAnswer,
      answered: answered, staleButton: staleButton?.button(), tapRoute: tapRoute,
      endsAtMs: endsAtMs, clearsNotification: clearsNotification, token: token)
  }
}

struct CardStartRecord: Record {
  /// Show at this time instead of now (iOS 26+), milliseconds since 1970.
  @Field var startAtMs: Double?
  /// What the phone says when a card opens by itself at its time.
  @Field var alertTitle: String?
  @Field var alertBody: String?
  /// Which card the island shows when several are up; the order card uses 100.
  @Field var relevance: Double = 50
  /// Ask Apple for a push token for this card, so a server could update or end it later.
  @Field var push: Bool = false
}
