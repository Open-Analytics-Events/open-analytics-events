import io.openanalyticsevents.client.OaeClient;
import io.openanalyticsevents.model.Track;
import java.net.URI;

/** Sends one event with the typed call of the model (io.openanalyticsevents.model). */
public class SendEvent {
  public static void main(String[] args) {
    try (var client = OaeClient.builder(URI.create(args[0]), "tck_write_key").build()) {
      client.track(new Track().userId("example-user").event("Java Quickstart").property("source", "example"));
    }
  }
}
