three.js's GLTFLoader and the two files it needs, unchanged from three@0.183.0's examples/jsm (MIT, see LICENSE).
They're copied here because electron-builder leaves every dependency's "examples" folder out of a build, so loading
them from node_modules worked in `npm start` and failed in the installed app. Copy them again when three is updated.
