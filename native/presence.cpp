// Holds one Rich Presence through Discord's Social SDK, for src/server.ts. It keeps no secrets on disk.
// Reads lines from stdin, tab-separated:   app <id> | token <access token> | set <field> <value> | apply | clear
// and writes one line per event to stdout: status <name> [error] | expiring | applied | failed <why>
#define DISCORDPP_IMPLEMENTATION
#include "discordpp.h"

#include <poll.h>
#include <unistd.h>

#include <csignal>
#include <cstdio>
#include <map>
#include <string>

static volatile std::sig_atomic_t stopping = 0;
static void say(const std::string& s) { std::printf("%s\n", s.c_str()); std::fflush(stdout); }
static std::string oneLine(std::string s) { for (char& c : s) if (c == '\n' || c == '\r') c = ' '; return s.substr(0, 300); }

int main() {
  std::signal(SIGTERM, [](int) { stopping = 1; });
  std::signal(SIGINT, [](int) { stopping = 1; });
  discordpp::Client client;
  bool connected = false;
  std::map<std::string, std::string> fields;

  client.SetStatusChangedCallback([&](discordpp::Client::Status s, discordpp::Client::Error e, int32_t detail) {
    connected = s == discordpp::Client::Status::Ready;
    std::string line = "status\t" + std::string(discordpp::Client::StatusToString(s));
    if (e != discordpp::Client::Error::None) line += "\t" + std::string(discordpp::Client::ErrorToString(e)) + " " + std::to_string(detail);
    say(line);
  });
  client.SetTokenExpirationCallback([] { say("expiring"); });

  auto apply = [&] {
    auto get = [&](const char* k) -> std::optional<std::string> { auto i = fields.find(k); return i == fields.end() || i->second.empty() ? std::nullopt : std::optional(i->second); };
    discordpp::Activity a;
    const std::string type = get("type").value_or("playing");
    a.SetType(type == "listening" ? discordpp::ActivityTypes::Listening : type == "watching" ? discordpp::ActivityTypes::Watching : type == "competing" ? discordpp::ActivityTypes::Competing : discordpp::ActivityTypes::Playing);
    if (auto n = get("name")) a.SetName(*n);
    a.SetDetails(get("details"));
    a.SetState(get("state"));
    if (get("largeImage") || get("smallImage")) {
      discordpp::ActivityAssets assets;
      assets.SetLargeImage(get("largeImage")); assets.SetLargeText(get("largeText"));
      assets.SetSmallImage(get("smallImage")); assets.SetSmallText(get("smallText"));
      a.SetAssets(assets);
    }
    if (auto start = get("start")) { discordpp::ActivityTimestamps t; t.SetStart(std::strtoull(start->c_str(), nullptr, 10)); a.SetTimestamps(t); }
    client.UpdateRichPresence(a, [](const discordpp::ClientResult& r) { say(r.Successful() ? "applied" : "failed\t" + oneLine(r.Error())); });
  };

  auto handle = [&](const std::string& line) {
    const size_t t1 = line.find('\t');
    const std::string verb = line.substr(0, t1), rest = t1 == std::string::npos ? "" : line.substr(t1 + 1);
    if (verb == "app") client.SetApplicationId(std::strtoull(rest.c_str(), nullptr, 10));
    else if (verb == "token") {
      client.UpdateToken(discordpp::AuthorizationTokenType::Bearer, rest, [&](const discordpp::ClientResult& r) {
        if (!r.Successful()) return say("failed\t" + oneLine(r.Error()));
        if (!connected) client.Connect();
      });
    } else if (verb == "set") { const size_t t2 = rest.find('\t'); if (t2 != std::string::npos) fields[rest.substr(0, t2)] = rest.substr(t2 + 1); }
    else if (verb == "clear") { fields.clear(); client.ClearRichPresence(); }
    else if (verb == "apply") { apply(); fields.clear(); }
  };

  std::string buffer;
  while (!stopping) {
    pollfd p{0, POLLIN, 0};
    if (poll(&p, 1, 50) > 0) {
      char chunk[4096];
      const ssize_t n = read(0, chunk, sizeof chunk);
      if (n <= 0) break; // the parent is gone
      buffer.append(chunk, static_cast<size_t>(n));
      for (size_t at; (at = buffer.find('\n')) != std::string::npos; buffer.erase(0, at + 1)) handle(buffer.substr(0, at));
    }
    discordpp::RunCallbacks();
  }
  client.ClearRichPresence();
  client.Disconnect();
  for (int i = 0; i < 20; i++) { discordpp::RunCallbacks(); usleep(50'000); }
}
