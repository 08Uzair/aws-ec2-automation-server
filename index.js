import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import {
  EC2Client,
  RunInstancesCommand,
  DescribeImagesCommand,
  DescribeSecurityGroupsCommand,
  DescribeKeyPairsCommand,
  DescribeInstancesCommand,
  waitUntilInstanceRunning,
} from "@aws-sdk/client-ec2";

dotenv.config();

const app = express();
app.use(cors());
app.use(express.json());

/* =====================================================
   🚀 CREATE INSTANCE (Automatic Everything)
===================================================== */
app.post("/create-instance", async (req, res) => {
  try {
    const { accessKeyId, secretAccessKey, region, repoUrl } = req.body;

    if (!accessKeyId || !secretAccessKey || !region || !repoUrl) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields",
      });
    }

    const ec2 = new EC2Client({
      region,
      credentials: { accessKeyId, secretAccessKey },
    });

    /* =====================================================
       1️⃣ Get Latest Amazon Linux 2 AMI
    ===================================================== */
    const imagesResponse = await ec2.send(
      new DescribeImagesCommand({
        Owners: ["amazon"],
        Filters: [
          { Name: "name", Values: ["amzn2-ami-hvm-*-x86_64-gp2"] },
          { Name: "state", Values: ["available"] },
        ],
      }),
    );

    if (!imagesResponse.Images.length) {
      throw new Error("No Amazon Linux AMI found");
    }

    const sortedImages = imagesResponse.Images.sort(
      (a, b) => new Date(b.CreationDate) - new Date(a.CreationDate),
    );

    const amiId = sortedImages[0].ImageId;

    /* =====================================================
       2️⃣ Get Default Security Group
    ===================================================== */
    const sgResponse = await ec2.send(
      new DescribeSecurityGroupsCommand({
        Filters: [{ Name: "group-name", Values: ["default"] }],
      }),
    );

    if (!sgResponse.SecurityGroups.length) {
      throw new Error("No default Security Group found");
    }

    const securityGroupId = sgResponse.SecurityGroups[0].GroupId;

    /* =====================================================
       3️⃣ Get First Available Key Pair
    ===================================================== */
    const keyResponse = await ec2.send(new DescribeKeyPairsCommand({}));

    if (!keyResponse.KeyPairs.length) {
      throw new Error("No Key Pair found. Please create one in AWS Console.");
    }

    const keyName = keyResponse.KeyPairs[0].KeyName;

    /* =====================================================
       4️⃣ UserData Script (Auto Docker Deployment)
    ===================================================== */
    const userDataScript = `#!/bin/bash
yum update -y
yum install docker git -y
service docker start
usermod -a -G docker ec2-user

cd /home/ec2-user
git clone ${repoUrl}
cd $(basename ${repoUrl} .git)

docker build -t myapp .
docker run -d -p 5173:5173 myapp
`;

    /* =====================================================
       5️⃣ Launch EC2 Instance
    ===================================================== */
    const runResponse = await ec2.send(
      new RunInstancesCommand({
        ImageId: amiId,

        // ✅ Free Tier eligible
        InstanceType: "t3.micro",

        MinCount: 1,
        MaxCount: 1,

        KeyName: keyName,

        // ✅ Ensures public IP gets attached
        NetworkInterfaces: [
          {
            DeviceIndex: 0,
            AssociatePublicIpAddress: true,
            Groups: [securityGroupId],
          },
        ],

        UserData: Buffer.from(userDataScript).toString("base64"),

        // ✅ Tag for easy identification
        TagSpecifications: [
          {
            ResourceType: "instance",
            Tags: [
              {
                Key: "Name",
                Value: "FreeTier-Test-Instance",
              },
            ],
          },
        ],
      }),
    );

    const instanceId = runResponse.Instances[0].InstanceId;

    /* =====================================================
       6️⃣ Wait Until Instance Running
    ===================================================== */
    await waitUntilInstanceRunning(
      { client: ec2, maxWaitTime: 180 },
      { InstanceIds: [instanceId] },
    );

    /* =====================================================
       7️⃣ Fetch Public IP
    ===================================================== */
    const describeResponse = await ec2.send(
      new DescribeInstancesCommand({
        InstanceIds: [instanceId],
      }),
    );

    const instance = describeResponse.Reservations[0].Instances[0];

    const publicIp = instance.PublicIpAddress;

    res.json({
      success: true,
      instanceId,
      publicIp,
      amiUsed: amiId,
      securityGroupUsed: securityGroupId,
      keyPairUsed: keyName,
      message: "Instance created and Docker app deployed successfully",
    });
  } catch (error) {
    console.error("ERROR:", error);
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

/* =====================================================
   🔹 Server Start
===================================================== */
app.listen(5000, () => {
  console.log("🚀 Server running on port 5000");
});
