# Live streaming

Open **Social Media > Posts > Live**. It connects OBS to your Social accounts for
broadcasting and reads a public TikTok LIVE so you can follow its comments, gifts and
totals. It works on the computer you are sitting at. The first time, **Set up live
streaming** lists the steps: set up OBS, connect accounts, or watch a TikTok LIVE.

bycoda ships no built-in game: if you want viewers to interact with your stream, ask a
bycoda chat to build that for your own scene.

## Rehearse or connect

1. Under **TikTok LIVE monitor**, choose **Run demo** to rehearse with simulated viewers,
   comments and gifts. To read a public TikTok LIVE, enter its handle or LIVE link and
   choose **Connect**. Wait for the connection status. bycoda tries again after a
   connection drops.
2. Read **Live events** to see what arrived. The **Euler API key** in the same place is
   optional.
3. The session report shows comments, gifts, diamonds and top gifters. Demo
   activity is labelled separately from TikTok activity.

## Set up OBS

1. Install OBS Studio if needed. Close it before the first setup if OBS WebSocket
   still needs to be enabled. Choose **Set up OBS** to enable WebSocket with a
   generated password and launch OBS.
2. Build the scenes you want in OBS. The broadcast uses the scene OBS shows when
   you start.
3. Connect your account in **Accounts** and finish its LIVE setup under **Tools**. In
   **Live**, choose the account under **Stream to**, choose **Start streaming** and check the
   scene and accounts in the question that follows.
4. Check the broadcast status. YouTube and Facebook can use their platform APIs
   when the account has the required Live access. TikTok, Instagram, LinkedIn
   and X use the RTMP address and key saved in Social. Follow any remaining
   instructions in the platform's producer screen.
5. Choose **Stop streaming** to end the OBS output and finish the broadcast where the
   platform API supports it. Disconnecting the live reader separately stops
   viewer intake and saves the report. If the outcome is uncertain, check OBS and
   the platform before another start. Before you choose **Confirm broadcast ended**,
   end any live or pending broadcast on the platform.

## Go live on several platforms at once

Under **Stream to**, tick every account you want. YouTube, Facebook, LinkedIn and
X are **Horizontal** and go out from the main OBS canvas. TikTok and Instagram are
**Vertical** and go out from the Aitum Vertical canvas. Up to six accounts can
share one broadcast, and the approval dialog lists every one of them.
When six accounts are selected, clear one to choose another.

- For TikTok or Instagram, install the Aitum Vertical plugin in OBS and add one
  stream output in its settings. bycoda fills that output with the account's server
  and key while you are live. Without it the start stops with a message before
  anything goes live.
- To send one canvas to two or more platforms, bycoda needs ffmpeg on your PATH.
  With a single platform per canvas ffmpeg is not needed.
- While live, each destination shows **Starting**, **Streaming**, **Failed** (with
  the reason) or **Ended**. One platform failing does not stop the others.
- Your upload must carry every destination at once: roughly the bitrate of each
  canvas times its number of destinations. Keep the total under about 75% of your
  upload speed.

**Configured OBS server** is a separate single choice and cannot be combined with
accounts.

Use **Configured OBS server** to broadcast with the server and key you enter under
**Manual OBS server & stream credentials**. After streaming to an account, save them again
before starting through that option.

## Run it from chat

Ask a bycoda chat on the same Host to “read the TikTok LIVE of @kanal” or “set up
OBS”. Starting an OBS broadcast from chat opens an exact owner approval in the
desktop app. Check the active scene and destination when reviewing it. For a
connected Social account in a project with publishing access, ask “go live on
YouTube” or “end the live broadcast”. The account must permit publishing and the
desktop asks for approval for each start. Name an existing OBS scene in chat to
use it instead of the scene OBS shows now.
