# FORGE relay (for playing away from home)

At home nothing here is needed: the phone finds the PC through the router by itself.

Away from home, the phone and the PC need a meeting point on the internet. This small program is that meeting point.
The PC connects **out** to it, so **no router settings and no port forwarding** are needed at home.
What the phone and PC send each other stays encrypted end to end; the relay only carries bytes it cannot read.

## 1. Run the relay on a small server

Any cheap server with a public address works (a VPS with 1 vCPU is plenty). It needs Node 18 or newer and these ports open:
`48600/tcp` (phones), `48601/tcp` (your PC), and, for video, `3478/udp+tcp` and `49152-65535/udp` (step 3).

```
node forge-relay.mjs --host your.server.name.or.ip
```

It prints one line starting with `FORGE-`. That is the connection code. Keep it private: it is the key to your relay.
The secret behind it is saved next to the script in `relay-secret.txt`; restart the relay and the code stays the same.
To keep it running: `pm2 start forge-relay.mjs -- --host your.server.name.or.ip`, or a systemd service.

## 2. Give the code to the PC

Paste the whole `FORGE-...` code into a text file named `outside-access.txt` in the FORGE data folder
(`%APPDATA%\FORGE` on Windows), then restart FORGE. (Or set the environment variable `FORGE_OUTSIDE_CODE`.)
Next time you pair a phone, the pairing link carries the outside address by itself. Phones that are already paired need to be paired again once, so they learn it.
The FORGE log shows `outside_connected` when the PC has reached the relay.

## 3. Video away from home (TURN)

Signaling works through the relay as soon as steps 1 and 2 are done. The video itself goes phone to PC directly when the
networks allow it. On many mobile networks it does not, so you also need a TURN server on the same machine. With coturn:

```
sudo apt install coturn
# /etc/turnserver.conf
listening-port=3478
external-ip=YOUR.SERVER.PUBLIC.IP
realm=forge
lt-cred-mech
user=forge:CHOOSE-A-LONG-PASSWORD
min-port=49152
max-port=65535
no-cli
```

Then start the relay with the TURN details so they are part of the code:

```
node forge-relay.mjs --host your.server.name.or.ip \
  --turn-url turn:your.server.name.or.ip:3478 --turn-user forge --turn-pass CHOOSE-A-LONG-PASSWORD
```

Paste the new code on the PC as in step 2. The PC passes the TURN details to paired phones itself.

## Limits

- One relay serves one PC (one secret).
- Remote pairing attempts all appear to come from the PC itself, so the PIN attempt limit is shared between remote phones.
- Not tested on a real server or real phones yet.
